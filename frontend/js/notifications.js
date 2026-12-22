import { prefersReducedMotion } from './animations.js';
import { escapeHtml } from './utilities.js';

const ICON_MAP = {
  success:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#34D399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
  error:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#F87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
  warning:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#FBBF24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#45D8FF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
};

function ensureContainer() {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }
  return container;
}

export function showToast({ type = 'info', title = '', message = '', duration = 4200 } = {}) {
  const container = ensureContainer();
  const safeType = ICON_MAP[type] ? type : 'info';

  const toast = document.createElement('div');
  toast.className = `toast toast--${safeType}`;
  toast.setAttribute('role', 'status');
  toast.innerHTML = `
    <div class="toast__icon">${ICON_MAP[safeType]}</div>
    <div class="toast__body">
      ${title ? `<div class="toast__title">${escapeHtml(title)}</div>` : ''}
      ${message ? `<div class="toast__message">${escapeHtml(message)}</div>` : ''}
    </div>
    <button type="button" class="toast__close" aria-label="Dismiss notification">&times;</button>
  `;

  let removed = false;
  let timerId = 0;

  const remove = () => {
    if (removed) return;
    removed = true;
    if (timerId) {
      clearTimeout(timerId);
      timerId = 0;
    }

    if (prefersReducedMotion() || !toast.parentNode) {
      toast.parentNode?.removeChild(toast);
      return;
    }

    toast.classList.add('is-leaving');
    setTimeout(() => {
      toast.parentNode?.removeChild(toast);
    }, 190);
  };

  toast.querySelector('.toast__close')?.addEventListener('click', remove);
  container.appendChild(toast);

  if (duration > 0) {
    timerId = setTimeout(remove, duration);
  }

  return remove;
}

export async function requestNotificationPermission() {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (window.Notification.permission === 'granted' || window.Notification.permission === 'denied') {
    return window.Notification.permission;
  }
  try {
    return await window.Notification.requestPermission();
  } catch {
    return 'default';
  }
}

export function showDesktopNotification({ title, body, url = '', tag = '' } = {}) {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return null;
  }
  if (window.Notification.permission !== 'granted') {
    return null;
  }

  try {
    const notification = new window.Notification(title || 'FixPilot Analysis Complete', {
      body: body || '',
      tag: tag || 'fixpilot-scan-complete',
      requireInteraction: true,
    });

    notification.onclick = () => {
      try {
        window.focus();
        if (url) {
          window.location.href = url;
        }
        notification.close();
      } catch {
        // Ignore focus/navigation errors
      }
    };

    return notification;
  } catch {
    return null;
  }
}

export function notifyScanComplete({
  scanId = '',
  targetUrl = '',
  overallScore = null,
  totalIssues = null,
  status = 'COMPLETED',
} = {}) {
  const isPartial = String(status).toUpperCase() === 'PARTIAL';
  const scorePart =
    overallScore !== null && overallScore !== undefined && Number.isFinite(Number(overallScore))
      ? `Health Score: ${Math.round(Number(overallScore))}/100`
      : 'Report Ready';
  const issuesPart =
    totalIssues !== null && totalIssues !== undefined && Number.isFinite(Number(totalIssues))
      ? `${totalIssues} ${Number(totalIssues) === 1 ? 'issue' : 'issues'} found`
      : '';
  const summaryParts = [scorePart, issuesPart].filter(Boolean).join(' • ');
  const hostLabel = targetUrl || 'Target website';
  const message = summaryParts ? `${hostLabel} — ${summaryParts}` : `${hostLabel} analysis finished.`;
  const reportUrl = scanId ? `/dashboard.html?scanId=${encodeURIComponent(scanId)}` : '';

  showCompletionPopup({
    targetUrl: hostLabel,
    overallScore,
    totalIssues: totalIssues ?? 0,
    status,
  });
  playCompletionChime(false);

  showDesktopNotification({
    title: isPartial ? 'FixPilot: Analysis Complete (Partial)' : 'FixPilot: Analysis Complete',
    body: message,
    url: reportUrl,
    tag: scanId ? `fixpilot-${scanId}` : 'fixpilot-scan-complete',
  });
}

export function notifyScanFailed({
  scanId = '',
  targetUrl = '',
  status = 'FAILED',
  reason = '',
} = {}) {
  const upper = String(status || 'FAILED').toUpperCase();
  const isCancelled = upper === 'CANCELLED';
  const isExpired = upper === 'EXPIRED';
  const title = isCancelled
    ? 'Analysis Cancelled'
    : isExpired
      ? 'Scan Session Expired'
      : 'Analysis Failed';
  const hostLabel = targetUrl || 'Target website';
  const detail = reason || (isCancelled ? 'The diagnostic scan was cancelled.' : 'The target website could not be analyzed.');
  const message = `${hostLabel} — ${detail}`;
  const scanUrl = scanId ? `/scan.html?scanId=${encodeURIComponent(scanId)}` : '';

  showToast({
    type: isCancelled || isExpired ? 'warning' : 'error',
    title,
    message,
    duration: 7500,
  });
  playCompletionChime(true);

  showDesktopNotification({
    title: `FixPilot: ${title}`,
    body: message,
    url: scanUrl,
    tag: scanId ? `fixpilot-${scanId}` : 'fixpilot-scan-failed',
  });
}

const NOTIF_DISMISSED_KEY = 'fixpilot_notif_prompt_v2_dismissed';
const NOTIF_SCAN_COUNT_KEY = 'fixpilot_notif_unanswered_scans';

function playCompletionChime(isError = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isError ? 330 : 587.33, ctx.currentTime);
    if (!isError) {
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.09);
    }
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
  } catch {
    // Ignore audio autoplay restrictions
  }
}

export function showNotificationPermissionPrompt({ scanId = '', everyNScans = 2 } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (!('Notification' in window)) return null;
  if (window.Notification.permission !== 'default') return null;
  try {
    if (localStorage.getItem(NOTIF_DISMISSED_KEY) === '1') return null;
  } catch {
    // Ignore storage errors
  }

  let shouldShow = true;
  if (scanId) {
    try {
      const seenKey = `fixpilot_notif_seen_${scanId}`;
      let scanCount = Number(localStorage.getItem(NOTIF_SCAN_COUNT_KEY) || '0') || 0;
      if (!sessionStorage.getItem(seenKey)) {
        scanCount += 1;
        localStorage.setItem(NOTIF_SCAN_COUNT_KEY, String(scanCount));
        sessionStorage.setItem(seenKey, '1');
      }
      // Show on the 1st scan, then again after every 2 scans (scan 1, 3, 5, ...) if unanswered
      shouldShow = scanCount === 1 || (scanCount - 1) % everyNScans === 0;
    } catch {
      shouldShow = true;
    }
  } else {
    try {
      const scanCount = Number(localStorage.getItem(NOTIF_SCAN_COUNT_KEY) || '0') || 0;
      shouldShow = scanCount === 0;
    } catch {
      shouldShow = true;
    }
  }

  if (!shouldShow) {
    return null;
  }

  if (document.getElementById('fp-notif-permission-prompt')) {
    return null;
  }

  const promptEl = document.createElement('div');
  promptEl.id = 'fp-notif-permission-prompt';
  promptEl.className = 'fp-notif-prompt';
  const isMobileView = Boolean(
    window.matchMedia?.('(max-width: 900px)')?.matches ||
    /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '')
  );
  const surfaceWord = isMobileView ? 'Mobile' : 'Desktop';
  const surfaceLower = isMobileView ? 'mobile' : 'desktop';

  promptEl.setAttribute('role', 'dialog');
  promptEl.setAttribute('aria-label', `${surfaceWord} notification permission`);
  promptEl.innerHTML = `
    <div class="fp-notif-prompt__head">
      <div class="fp-notif-prompt__icon">${ICON_MAP.info}</div>
      <div class="fp-notif-prompt__copy">
        <div class="fp-notif-prompt__title">Enable ${surfaceWord} Notifications?</div>
        <div class="fp-notif-prompt__desc">Get a ${surfaceLower} pop-up the moment your website analysis finishes.</div>
      </div>
    </div>
    <div class="fp-notif-prompt__actions">
      <button type="button" id="fp-notif-deny-btn" class="btn btn--secondary btn--sm">Deny</button>
      <button type="button" id="fp-notif-allow-btn" class="btn btn--primary btn--sm">Allow</button>
    </div>
  `;

  const close = () => {
    promptEl.classList.add('is-leaving');
    setTimeout(() => promptEl.remove(), 200);
  };

  promptEl.querySelector('#fp-notif-deny-btn')?.addEventListener('click', () => {
    try {
      localStorage.setItem(NOTIF_DISMISSED_KEY, '1');
      localStorage.removeItem(NOTIF_SCAN_COUNT_KEY);
    } catch {
      // Ignore storage errors
    }
    close();
  });

  promptEl.querySelector('#fp-notif-allow-btn')?.addEventListener('click', async () => {
    const allowBtn = promptEl.querySelector('#fp-notif-allow-btn');
    if (allowBtn) allowBtn.disabled = true;
    try {
      localStorage.removeItem(NOTIF_SCAN_COUNT_KEY);
    } catch {
      // Ignore storage errors
    }
    await requestNotificationPermission();
    close();
  });

  document.body.appendChild(promptEl);
  return close;
}

export function showCompletionPopup({
  targetUrl = '',
  overallScore = null,
  totalIssues = 0,
  status = 'COMPLETED',
} = {}) {
  if (typeof document === 'undefined') return null;
  document.getElementById('fp-complete-popup')?.remove();

  const isPartial = String(status).toUpperCase() === 'PARTIAL';
  const hasScore =
    overallScore !== null && overallScore !== undefined && Number.isFinite(Number(overallScore));
  const scoreText = hasScore ? `${Math.round(Number(overallScore))} / 100` : 'N/A';

  const popup = document.createElement('div');
  popup.id = 'fp-complete-popup';
  popup.className = 'fp-complete-popup';
  popup.setAttribute('role', 'alertdialog');
  popup.setAttribute('aria-live', 'assertive');
  popup.innerHTML = `
    <div class="fp-complete-popup__header">
      <div class="fp-complete-popup__icon">
        ${isPartial ? ICON_MAP.warning : ICON_MAP.success}
      </div>
      <div class="fp-complete-popup__titles">
        <div class="fp-complete-popup__title">${isPartial ? 'Analysis Complete (Partial)' : 'Analysis Complete'}</div>
        <div class="fp-complete-popup__subtitle">${escapeHtml(targetUrl || 'Website diagnostic finished')}</div>
      </div>
      <button type="button" class="toast__close" aria-label="Dismiss notification">&times;</button>
    </div>
    <div class="fp-complete-popup__stats">
      <div class="fp-complete-popup__stat">
        <span>Health Score</span>
        <strong>${escapeHtml(scoreText)}</strong>
      </div>
      <div class="fp-complete-popup__stat">
        <span>Issues Found</span>
        <strong>${escapeHtml(String(totalIssues ?? 0))}</strong>
      </div>
    </div>
    <div class="fp-complete-popup__actions">
      <button type="button" class="btn btn--primary btn--sm js-popup-ok">OK, Got It</button>
    </div>
  `;

  const close = () => {
    if (!popup.parentNode) return;
    popup.classList.add('is-leaving');
    setTimeout(() => popup.remove(), 200);
  };

  popup.querySelector('.toast__close')?.addEventListener('click', close);
  popup.querySelector('.js-popup-ok')?.addEventListener('click', close);
  document.body.appendChild(popup);
  return close;
}
