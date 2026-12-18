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
