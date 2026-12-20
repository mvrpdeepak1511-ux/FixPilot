import { createScan, isBackendReady, isTransientBackendError, onBackendStatus, wakeBackend } from './api.js';
import { getCurrentAuthState, initAuthUi, openAuthModal } from './auth.js';
import { initAmbientEffects, initLandingAnimations, prefersReducedMotion } from './animations.js';
import { initHeaderNavigation } from './navigation.js';
import { showDesktopNotification, showNotificationPermissionPrompt, showToast } from './notifications.js';
import { initLucideIcons, isValidHttpUrl, normalizeUrlInput } from './utilities.js';

let selectedScanMode = 'analyze';

function initModeSelectorIndicator() {
  const selector = document.querySelector('.mode-selector');
  const indicator = selector?.querySelector('.mode-selector__indicator');
  const tabs = selector ? Array.from(selector.querySelectorAll('.mode-tab')) : [];
  const submitBtn = document.getElementById('analyze-submit-btn');
  if (!selector || !indicator || !tabs.length) return;

  const positionTo = (tab) => {
    if (!tab) return;
    const left = tab.offsetLeft - 4;
    indicator.style.width = `${tab.offsetWidth}px`;
    indicator.style.transform = `translateX(${left}px)`;
    selector.classList.add('has-indicator');
  };

  const activeTab = selector.querySelector('.mode-tab.is-active') || tabs[0];
  selectedScanMode = activeTab?.getAttribute('data-mode') === 'repair' ? 'repair' : 'analyze';
  positionTo(activeTab);

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const mode = tab.getAttribute('data-mode') === 'repair' ? 'repair' : 'analyze';
      if (mode === 'repair' && !getCurrentAuthState().emailVerified) {
        openAuthModal('signin', {
          message: 'Repair Mode requires a signed-in account with a verified email address.',
          messageType: 'warning',
        });
        return;
      }
      selectedScanMode = mode;
      tabs.forEach((t) => {
        t.classList.remove('is-active');
        t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('is-active');
      tab.setAttribute('aria-selected', 'true');
      positionTo(tab);
      const labelSpan = submitBtn?.querySelector('span');
      if (labelSpan && !submitBtn?.classList.contains('is-loading')) {
        labelSpan.textContent = mode === 'repair' ? 'Analyze & Repair' : 'Analyze Website';
      }
    });
  });

  if (!prefersReducedMotion()) {
    tabs.forEach((tab) => {
      tab.addEventListener('mouseenter', () => positionTo(tab));
      tab.addEventListener('focus', () => positionTo(tab));
    });
    selector.addEventListener('mouseleave', () => {
      positionTo(selector.querySelector('.mode-tab.is-active') || tabs[0]);
    });
  }

  window.addEventListener('resize', () => {
    positionTo(selector.querySelector('.mode-tab.is-active') || tabs[0]);
  });
}

function initFaqAccordion() {
  const items = document.querySelectorAll('.faq-item');
  items.forEach((item) => {
    const trigger = item.querySelector('.faq-trigger');
    if (!trigger) return;
    trigger.addEventListener('click', () => {
      const willOpen = !item.classList.contains('is-open');
      items.forEach((other) => {
        other.classList.remove('is-open');
        other.querySelector('.faq-trigger')?.setAttribute('aria-expanded', 'false');
      });
      if (willOpen) {
        item.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
      }
    });
  });
}

function setButtonLoading(button, isLoading, loadingText = 'Starting Scan...') {
  if (!button) return;
  const labelSpan = button.querySelector('span');
  if (isLoading) {
    button.dataset.originalLabel = labelSpan ? labelSpan.textContent : button.textContent;
    button.classList.add('is-loading');
    button.disabled = true;
    if (labelSpan) {
      labelSpan.textContent = loadingText;
    }
  } else {
    button.classList.remove('is-loading');
    button.disabled = false;
    if (labelSpan && button.dataset.originalLabel) {
      labelSpan.textContent = button.dataset.originalLabel;
    }
  }
}

function initLandingForm() {
  const form = document.getElementById('scan-launch-form');
  const urlInput = document.getElementById('url-input');
  const authCheckbox = document.getElementById('auth-checkbox');
  const feedback = document.getElementById('url-feedback');
  const submitBtn = document.getElementById('analyze-submit-btn');

  if (!form) return;

  const setFeedback = (message, state = 'neutral') => {
    if (!feedback) return;
    feedback.textContent = message;
    feedback.classList.remove('is-error', 'is-valid');
    urlInput?.classList.remove('is-invalid');
    if (state === 'error') {
      feedback.classList.add('is-error');
      urlInput?.classList.add('is-invalid');
    } else if (state === 'valid') {
      feedback.classList.add('is-valid');
    }
  };

  const updateValidationState = () => {
    const raw = (urlInput?.value || '').trim();
    if (!raw) {
      setFeedback('Enter any public HTTP or HTTPS website URL to begin diagnostics.', 'neutral');
      if (submitBtn) submitBtn.disabled = true;
      return false;
    }
    const candidate = normalizeUrlInput(raw);
    if (isValidHttpUrl(candidate)) {
      setFeedback(`Ready to inspect ${candidate}`, 'valid');
      if (submitBtn) submitBtn.disabled = false;
      return true;
    }
    setFeedback('Please enter a valid URL (e.g., https://example.com).', 'error');
    if (submitBtn) submitBtn.disabled = true;
    return false;
  };

  if (submitBtn) submitBtn.disabled = true;
  urlInput?.addEventListener('input', updateValidationState);
  if (urlInput?.value) {
    updateValidationState();
  }

  let isSubmitting = false;
  let pendingRetryBtn = null;

  const clearRetryButton = () => {
    if (pendingRetryBtn) {
      pendingRetryBtn.remove();
      pendingRetryBtn = null;
    }
  };

  const showRetryButton = (onRetry) => {
    clearRetryButton();
    if (!feedback || !feedback.parentNode) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--secondary btn--sm';
    btn.style.marginTop = '10px';
    btn.textContent = 'Retry Connection';
    btn.addEventListener('click', () => {
      clearRetryButton();
      onRetry();
    });
    feedback.insertAdjacentElement('afterend', btn);
    pendingRetryBtn = btn;
  };

  onBackendStatus((detail) => {
    if (!detail) return;
    if (detail.state === 'waking' && isSubmitting) {
      setButtonLoading(submitBtn, true, 'Starting analysis engine...');
      setFeedback('Starting analysis engine...', 'neutral');
    } else if (detail.state === 'ready') {
      clearRetryButton();
      if (isSubmitting) {
        setButtonLoading(submitBtn, true, 'Starting Scan...');
        setFeedback('Validating target URL and queueing Chromium instance...', 'neutral');
      }
    }
  });

  const executeScanSubmission = async (normalizedUrl) => {
    if (isSubmitting) return;
    isSubmitting = true;
    clearRetryButton();

    try {
      const initialLabel = isBackendReady() ? 'Starting Scan...' : 'Starting analysis engine...';
      setButtonLoading(submitBtn, true, initialLabel);
      setFeedback(
        isBackendReady()
          ? 'Validating target URL and queueing Chromium instance...'
          : 'Starting analysis engine...',
        'neutral'
      );

      const result = await createScan({
        url: normalizedUrl,
        authorized: true,
        mode: selectedScanMode,
        useDemo: false,
        onWakeStatus: (status) => {
          if (status.state === 'waking') {
            setButtonLoading(submitBtn, true, 'Starting analysis engine...');
            setFeedback('Starting analysis engine...', 'neutral');
          } else if (status.state === 'ready') {
            setButtonLoading(submitBtn, true, 'Starting Scan...');
            setFeedback('Validating target URL and queueing Chromium instance...', 'neutral');
          }
        },
      });

      window.location.href = `/scan.html?scanId=${encodeURIComponent(result.scanId)}`;
    } catch (error) {
      const message = error?.message || 'Scan creation failed.';
      setFeedback(message, 'error');
      showToast({
        type: 'error',
        title: 'Unable to start scan',
        message,
      });
      showDesktopNotification({
        title: 'FixPilot: Analysis Failed',
        body: `${normalizedUrl} — ${message}`,
        tag: 'fixpilot-scan-failed',
      });
      setButtonLoading(submitBtn, false);
      if (isTransientBackendError(error) || error?.code === 'BACKEND_WAKE_TIMEOUT') {
        showRetryButton(() => executeScanSubmission(normalizedUrl));
      }
    } finally {
      isSubmitting = false;
    }
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const normalizedUrl = normalizeUrlInput(urlInput?.value || '');
    if (!normalizedUrl || !isValidHttpUrl(normalizedUrl)) {
      setFeedback('Please enter a valid URL (e.g., https://example.com).', 'error');
      if (submitBtn) submitBtn.disabled = true;
      urlInput?.focus();
      return;
    }

    if (!authCheckbox?.checked) {
      setFeedback('Please confirm you own or are authorized to test this website.', 'error');
      authCheckbox?.focus();
      return;
    }

    if (urlInput) {
      urlInput.value = normalizedUrl;
    }

    await executeScanSubmission(normalizedUrl);
  });
}

async function checkBackendReadiness() {
  try {
    await wakeBackend({ maxWaitMs: 90000 });
  } catch (error) {
    if (isTransientBackendError(error) || error?.code === 'BACKEND_WAKE_TIMEOUT') {
      showToast({
        type: 'warning',
        title: 'Analysis engine is still waking up',
        message: 'Click Retry Connection or submit your URL again in a moment.',
      });
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initHeaderNavigation();
  initLucideIcons();
  initLandingAnimations();
  initAmbientEffects();
  initModeSelectorIndicator();
  initFaqAccordion();
  initLandingForm();
  initAuthUi({
    onAuthResolved: (authState) => {
      const selector = document.querySelector('.mode-selector');
      const analyzeTab = selector?.querySelector('.mode-tab[data-mode="analyze"]');
      const repairTab = selector?.querySelector('.mode-tab[data-mode="repair"]');
      if (repairTab) {
        const canRepair = Boolean(authState?.emailVerified);
        repairTab.hidden = !canRepair;
        repairTab.disabled = !canRepair;
        if (!canRepair && selectedScanMode === 'repair' && analyzeTab) {
          analyzeTab.click();
        }
      }
      if (selector) {
        let hint = document.getElementById('fp-guest-mode-hint');
        if (!authState?.emailVerified) {
          if (!hint) {
            hint = document.createElement('div');
            hint.id = 'fp-guest-mode-hint';
            hint.className = 'fp-mode-hint';
            selector.insertAdjacentElement('afterend', hint);
          }
          hint.hidden = false;
          hint.innerHTML = `
            <span>Guest Mode: Analyze Mode only. Sign in or sign up with a verified account to unlock Repair Mode &amp; GitHub.</span>
            <button type="button" class="fp-auth-link" id="fp-hint-signin-btn">Sign in</button>
            <button type="button" class="fp-auth-link" id="fp-hint-signup-btn">Sign up</button>
          `;
          hint.querySelector('#fp-hint-signin-btn')?.addEventListener('click', () => openAuthModal('signin'));
          hint.querySelector('#fp-hint-signup-btn')?.addEventListener('click', () => openAuthModal('signup'));
        } else if (hint) {
          hint.hidden = true;
        }
      }
    },
  });
  checkBackendReadiness();
  showNotificationPermissionPrompt();
});
