import { createScan, getHealth } from './api.js';
import { initAmbientEffects, initLandingAnimations, prefersReducedMotion } from './animations.js';
import { initHeaderNavigation } from './navigation.js';
import { showToast } from './notifications.js';
import { initLucideIcons, isValidHttpUrl, normalizeUrlInput } from './utilities.js';

function initModeSelectorIndicator() {
  const selector = document.querySelector('.mode-selector');
  const indicator = selector?.querySelector('.mode-selector__indicator');
  const tabs = selector ? Array.from(selector.querySelectorAll('.mode-tab')) : [];
  if (!selector || !indicator || !tabs.length) return;

  const positionTo = (tab) => {
    if (!tab) return;
    const left = tab.offsetLeft - 4;
    indicator.style.width = `${tab.offsetWidth}px`;
    indicator.style.transform = `translateX(${left}px)`;
    selector.classList.add('has-indicator');
  };

  const activeTab = selector.querySelector('.mode-tab.is-active') || tabs[0];
  positionTo(activeTab);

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

  form.addEventListener('submit', async (event) => {
    event.preventDefault();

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

    try {
      setButtonLoading(submitBtn, true, 'Starting Scan...');
      setFeedback('Validating target URL and queueing Chromium instance...', 'neutral');

      const result = await createScan({
        url: normalizedUrl,
        authorized: true,
        mode: 'analyze',
        useDemo: false,
      });

      window.location.href = `/scan.html?scanId=${encodeURIComponent(result.scanId)}`;
    } catch (error) {
      setFeedback(error.message || 'Scan creation failed.', 'error');
      showToast({
        type: 'error',
        title: 'Unable to start scan',
        message: error.message || 'Please check the target URL and try again.',
      });
      setButtonLoading(submitBtn, false);
    }
  });
}

async function checkBackendReadiness() {
  try {
    await getHealth();
  } catch (error) {
    if (error?.isNetworkError) {
      showToast({
        type: 'warning',
        title: 'Backend connection warning',
        message: error.message,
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
  checkBackendReadiness();
});
