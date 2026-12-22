/**
 * FixPilot Auth & Guest Mode UI Module
 * Handles Sign In, Sign Up, Email Verification ("Check your inbox"),
 * Password Reset, Sign Out, and Guest Mode state across all pages.
 */

import {
  getAuthStatus,
  registerUser,
  loginUser,
  resendVerificationEmail,
  requestPasswordReset,
  logoutUser,
  getStoredAuthToken,
  setStoredAuthToken,
  isGuestModeChosen,
  setGuestModeChosen,
} from './api.js';

let authState = {
  loaded: false,
  authenticated: false,
  emailVerified: false,
  isGuest: true,
  user: null,
  firebaseConfigured: true,
};

let pendingVerify = {
  email: '',
  password: '',
  pendingToken: '',
};

const FIREBASE_COOLDOWN_KEY = 'fixpilot_firebase_rate_limit_until';
const FIREBASE_VERIF_COUNT_KEY = 'fixpilot_firebase_verif_count';
const FIREBASE_MAX_VERIFICATIONS = 5;
const FIREBASE_COOLDOWN_MS = 5 * 60 * 1000;
let cooldownIntervalId = null;

function getVerifSentCount() {
  try {
    const val = Number.parseInt(localStorage.getItem(FIREBASE_VERIF_COUNT_KEY) || '0', 10);
    return Number.isFinite(val) && val >= 0 ? val : 0;
  } catch {
    return 0;
  }
}

function recordVerificationSent() {
  const next = Math.min(FIREBASE_MAX_VERIFICATIONS, getVerifSentCount() + 1);
  try {
    localStorage.setItem(FIREBASE_VERIF_COUNT_KEY, String(next));
  } catch {
    // Ignore storage errors
  }
  updateBottomLeftTimerUi();
}

function getFirebaseCooldownUntil() {
  try {
    const val = Number(localStorage.getItem(FIREBASE_COOLDOWN_KEY) || 0);
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

function getRemainingCooldownMs() {
  const remaining = getFirebaseCooldownUntil() - Date.now();
  return remaining > 0 ? remaining : 0;
}

function formatCooldownMmSs(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function startFirebaseCooldown(durationMs = FIREBASE_COOLDOWN_MS) {
  const until = Date.now() + durationMs;
  try {
    localStorage.setItem(FIREBASE_COOLDOWN_KEY, String(until));
    localStorage.setItem(FIREBASE_VERIF_COUNT_KEY, String(FIREBASE_MAX_VERIFICATIONS));
  } catch {
    // Ignore storage errors
  }
  updateBottomLeftTimerUi();
}

function clearFirebaseCooldown() {
  try {
    localStorage.removeItem(FIREBASE_COOLDOWN_KEY);
    localStorage.removeItem(FIREBASE_VERIF_COUNT_KEY);
  } catch {
    // Ignore storage errors
  }
  updateBottomLeftTimerUi();
}

function updateBottomLeftTimerUi() {
  const container = document.getElementById('fp-bottom-left-timer');
  if (!container) return;
  const toggleBtn = container.querySelector('#fp-tilde-toggle-btn');
  const statusEl = container.querySelector('#fp-rate-timer-status');
  const clockEl = container.querySelector('#fp-rate-timer-clock');
  const leftEl = container.querySelector('#fp-rate-verifs-left');
  const remaining = getRemainingCooldownMs();
  const verifsLeft = remaining > 0 ? 0 : Math.max(0, FIREBASE_MAX_VERIFICATIONS - getVerifSentCount());

  if (leftEl) {
    leftEl.textContent = `Verifications left (est.): ${verifsLeft} / ${FIREBASE_MAX_VERIFICATIONS}`;
  }

  if (remaining > 0) {
    toggleBtn?.classList.add('is-cooling');
    if (statusEl) statusEl.textContent = 'Firebase verification email limit depleted. Retry in:';
    if (clockEl) clockEl.textContent = formatCooldownMmSs(remaining);
    if (!cooldownIntervalId) {
      cooldownIntervalId = setInterval(() => {
        if (getRemainingCooldownMs() <= 0) {
          clearInterval(cooldownIntervalId);
          cooldownIntervalId = null;
          clearFirebaseCooldown();
        } else {
          updateBottomLeftTimerUi();
        }
      }, 1000);
    }
  } else {
    toggleBtn?.classList.remove('is-cooling');
    if (statusEl) statusEl.textContent = 'Firebase verification email quota: Ready';
    if (clockEl) clockEl.textContent = '00:00';
    if (cooldownIntervalId) {
      clearInterval(cooldownIntervalId);
      cooldownIntervalId = null;
    }
  }
}

function ensureBottomLeftTimerWidget() {
  let container = document.getElementById('fp-bottom-left-timer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'fp-bottom-left-timer';
    container.className = 'fp-bottom-left-timer';
    container.innerHTML = `
      <div id="fp-rate-timer-panel" class="fp-rate-panel" hidden>
        <div class="fp-rate-panel__title">Firebase Email Timer</div>
        <div id="fp-rate-verifs-left" class="fp-rate-panel__quota">Verifications left (est.): 5 / 5</div>
        <div id="fp-rate-timer-status" class="fp-rate-panel__status">Firebase verification email quota: Ready</div>
        <div id="fp-rate-timer-clock" class="fp-rate-panel__clock tabular-nums">00:00</div>
      </div>
      <button type="button" id="fp-tilde-toggle-btn" class="fp-tilde-btn" title="Toggle Firebase email timer (~)" aria-expanded="false" aria-controls="fp-rate-timer-panel">~</button>
    `;
    document.body.appendChild(container);

    const toggleBtn = container.querySelector('#fp-tilde-toggle-btn');
    const panel = container.querySelector('#fp-rate-timer-panel');
    toggleBtn?.addEventListener('click', () => {
      if (!panel) return;
      const willOpen = panel.hidden;
      panel.hidden = !willOpen;
      toggleBtn.setAttribute('aria-expanded', String(willOpen));
    });
  }
  updateBottomLeftTimerUi();
}

const resolvedCallbacks = new Set();
let modalInitialized = false;
let currentView = 'signin';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function getCurrentAuthState() {
  return { ...authState };
}

function notifyAuthChanged() {
  const snapshot = getCurrentAuthState();
  for (const cb of resolvedCallbacks) {
    try {
      cb(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  }
  window.dispatchEvent(new CustomEvent('fixpilot:auth-changed', { detail: snapshot }));
}

function applyBackendAuthPayload(data) {
  const authenticated = Boolean(data?.authenticated && data?.user);
  const emailVerified = Boolean(authenticated && data?.user?.emailVerified);
  authState = {
    loaded: true,
    authenticated,
    emailVerified,
    isGuest: !emailVerified,
    user: data?.user || null,
    firebaseConfigured: data?.firebaseConfigured !== false,
  };
  if (emailVerified) {
    setGuestModeChosen(false);
  }
  renderAccountWidgets();
  notifyAuthChanged();
  return getCurrentAuthState();
}

export async function refreshAuthState() {
  try {
    const data = await getAuthStatus();
    if (!data?.authenticated && getStoredAuthToken()) {
      setStoredAuthToken('');
    }
    return applyBackendAuthPayload(data);
  } catch {
    authState = {
      loaded: true,
      authenticated: false,
      emailVerified: false,
      isGuest: true,
      user: null,
      firebaseConfigured: true,
    };
    renderAccountWidgets();
    notifyAuthChanged();
    return getCurrentAuthState();
  }
}

function ensureAuthModal() {
  if (modalInitialized && document.getElementById('fp-auth-modal')) {
    return document.getElementById('fp-auth-modal');
  }
  modalInitialized = true;

  const modal = document.createElement('div');
  modal.id = 'fp-auth-modal';
  modal.className = 'fp-auth-modal';
  modal.hidden = true;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'fp-auth-title');

  modal.innerHTML = `
    <div class="fp-auth-backdrop" data-auth-close="true"></div>
    <div class="fp-auth-dialog">
      <button type="button" class="fp-auth-close" id="fp-auth-close-btn" aria-label="Close authentication dialog">&times;</button>
      <div class="fp-auth-header">
        <span class="fp-auth-badge" id="fp-auth-badge">Account Access</span>
        <h2 class="fp-auth-title" id="fp-auth-title">Sign in to FixPilot</h2>
        <p class="fp-auth-subtitle" id="fp-auth-subtitle">Sign in with a verified account to connect GitHub and use Repair Mode.</p>
      </div>
      <div class="fp-auth-alert" id="fp-auth-alert" hidden></div>
      <div class="fp-auth-body" id="fp-auth-body"></div>
    </div>
  `;

  document.body.appendChild(modal);

  modal.addEventListener('click', (e) => {
    if (e.target.closest('[data-auth-close="true"]') || e.target.closest('#fp-auth-close-btn')) {
      closeAuthModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) {
      closeAuthModal();
    }
  });

  return modal;
}

export function closeAuthModal() {
  const modal = document.getElementById('fp-auth-modal');
  if (modal) modal.hidden = true;
}

function setAuthAlert(message, type = 'error') {
  const alertEl = document.getElementById('fp-auth-alert');
  if (!alertEl) return;
  if (!message) {
    alertEl.hidden = true;
    alertEl.textContent = '';
    alertEl.className = 'fp-auth-alert';
    return;
  }
  alertEl.hidden = false;
  alertEl.textContent = message;
  alertEl.className = `fp-auth-alert fp-auth-alert--${type}`;
}

function renderModalView(view, options = {}) {
  currentView = view;
  const modal = ensureAuthModal();
  const titleEl = document.getElementById('fp-auth-title');
  const subtitleEl = document.getElementById('fp-auth-subtitle');
  const badgeEl = document.getElementById('fp-auth-badge');
  const bodyEl = document.getElementById('fp-auth-body');

  setAuthAlert(options.message || '', options.messageType || 'info');

  if (view === 'signup') {
    badgeEl.textContent = 'Create Account';
    titleEl.textContent = 'Sign up for FixPilot';
    subtitleEl.textContent = 'Create an account with email and password. Email verification is required before Repair Mode or GitHub access.';
    bodyEl.innerHTML = `
      <form id="fp-auth-signup-form" class="fp-auth-form">
        <label class="fp-auth-field">
          <span>Email address</span>
          <input type="email" name="email" required autocomplete="email" placeholder="you@example.com" value="${escapeHtml(options.email || pendingVerify.email || '')}" />
        </label>
        <label class="fp-auth-field">
          <span>Password (min 6 characters)</span>
          <div class="fp-password-wrap">
            <input type="password" name="password" required minlength="6" autocomplete="new-password" placeholder="Create a strong password" />
            <button type="button" class="fp-password-toggle" data-password-toggle="true" aria-label="Show password" aria-pressed="false">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
        </label>
        <button type="submit" class="btn btn--primary fp-auth-submit" id="fp-auth-submit-btn">Create account</button>
      </form>
      <div class="fp-auth-footer-links">
        <button type="button" class="fp-auth-link" data-auth-switch="signin">Already have an account? Sign in</button>
        <button type="button" class="fp-auth-link fp-auth-link--muted" data-auth-guest="true">Continue as guest (Analyze Mode only)</button>
      </div>
    `;
  } else if (view === 'verify') {
    const emailText = options.email || pendingVerify.email || 'your email address';
    badgeEl.textContent = 'Email Verification';
    titleEl.textContent = 'Check your inbox';
    subtitleEl.textContent = `We sent a verification link to ${emailText}. Verify your email before signing in to unlock Repair Mode and GitHub.`;
    bodyEl.innerHTML = `
      <div class="fp-auth-verify-box">
        <p>1. Open the verification email sent to <strong>${escapeHtml(emailText)}</strong>.</p>
        <p>2. Click the verification link in that email.</p>
        <p>3. Return here and click <strong>I've verified — Sign in</strong>.</p>
      </div>
      <div class="fp-auth-actions-stack">
        <button type="button" class="btn btn--primary fp-auth-submit" id="fp-auth-resend-btn">Resend verification email</button>
        <button type="button" class="btn btn--secondary fp-auth-submit" data-auth-switch="signin">I've verified — Sign in</button>
        <button type="button" class="fp-auth-link fp-auth-link--muted" data-auth-guest="true">Continue as guest (Analyze Mode only)</button>
      </div>
    `;
  } else if (view === 'reset') {
    badgeEl.textContent = 'Password Reset';
    titleEl.textContent = 'Reset your password';
    subtitleEl.textContent = 'Enter your account email and we will send a password reset link.';
    bodyEl.innerHTML = `
      <form id="fp-auth-reset-form" class="fp-auth-form">
        <label class="fp-auth-field">
          <span>Email address</span>
          <input type="email" name="email" required autocomplete="email" placeholder="you@example.com" value="${escapeHtml(options.email || pendingVerify.email || '')}" />
        </label>
        <button type="submit" class="btn btn--primary fp-auth-submit" id="fp-auth-submit-btn">Send reset email</button>
      </form>
      <div class="fp-auth-footer-links">
        <button type="button" class="fp-auth-link" data-auth-switch="signin">Back to Sign in</button>
        <button type="button" class="fp-auth-link fp-auth-link--muted" data-auth-guest="true">Continue as guest</button>
      </div>
    `;
  } else {
    badgeEl.textContent = 'Account Access';
    titleEl.textContent = 'Sign in to FixPilot';
    subtitleEl.textContent = 'Verified accounts can connect GitHub repositories and use Repair Mode. Your current guest session stays intact.';
    bodyEl.innerHTML = `
      <form id="fp-auth-signin-form" class="fp-auth-form">
        <label class="fp-auth-field">
          <span>Email address</span>
          <input type="email" name="email" required autocomplete="email" placeholder="you@example.com" value="${escapeHtml(options.email || pendingVerify.email || '')}" />
        </label>
        <label class="fp-auth-field">
          <span>Password</span>
          <div class="fp-password-wrap">
            <input type="password" name="password" required autocomplete="current-password" placeholder="Enter your password" />
            <button type="button" class="fp-password-toggle" data-password-toggle="true" aria-label="Show password" aria-pressed="false">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
        </label>
        <div class="fp-auth-inline-row">
          <button type="button" class="fp-auth-link" data-auth-switch="reset">Forgot password?</button>
        </div>
        <button type="submit" class="btn btn--primary fp-auth-submit" id="fp-auth-submit-btn">Sign in</button>
      </form>
      <div class="fp-auth-footer-links">
        <button type="button" class="fp-auth-link" data-auth-switch="signup">Need an account? Sign up</button>
        <button type="button" class="fp-auth-link fp-auth-link--muted" data-auth-guest="true">Continue as guest (Analyze Mode only)</button>
      </div>
    `;
  }

  bindModalBodyHandlers(modal);
}

function bindModalBodyHandlers(modal) {
  const bodyEl = modal.querySelector('#fp-auth-body');
  if (!bodyEl) return;

  bodyEl.querySelectorAll('[data-password-toggle="true"]').forEach((toggleBtn) => {
    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const input = toggleBtn.closest('.fp-password-wrap')?.querySelector('input');
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggleBtn.setAttribute('aria-pressed', String(show));
      toggleBtn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggleBtn.innerHTML = show
        ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
        : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
    });
  });

  bodyEl.querySelectorAll('[data-auth-switch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      renderModalView(btn.getAttribute('data-auth-switch'));
    });
  });

  bodyEl.querySelectorAll('[data-auth-guest]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setGuestModeChosen(true);
      closeAuthModal();
      renderAccountWidgets();
      notifyAuthChanged();
    });
  });

  const signInForm = bodyEl.querySelector('#fp-auth-signin-form');
  if (signInForm) {
    signInForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = signInForm.email.value.trim();
      const password = signInForm.password.value;
      const submitBtn = bodyEl.querySelector('#fp-auth-submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing in...';
      setAuthAlert('');
      try {
        const res = await loginUser({ email, password });
        if (res.token) setStoredAuthToken(res.token);
        applyBackendAuthPayload(res);
        closeAuthModal();
      } catch (err) {
        if (err.code === 'EMAIL_NOT_VERIFIED') {
          pendingVerify = {
            email,
            password,
            pendingToken: err.data?.pendingToken || '',
          };
          renderModalView('verify', {
            email,
            message: err.message || 'Please verify your email address before signing in.',
            messageType: 'warning',
          });
          return;
        }
        setAuthAlert(err.message || 'Sign in failed. Please check your credentials.', 'error');
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Sign in';
        }
      }
    });
  }

  const signUpForm = bodyEl.querySelector('#fp-auth-signup-form');
  if (signUpForm) {
    signUpForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = signUpForm.email.value.trim();
      const password = signUpForm.password.value;
      const submitBtn = bodyEl.querySelector('#fp-auth-submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating account...';
      setAuthAlert('');
      try {
        const res = await registerUser({ email, password });
        pendingVerify = {
          email,
          password,
          pendingToken: res.pendingToken || '',
        };
        if (res.requiresVerification !== false) {
          recordVerificationSent();
          renderModalView('verify', {
            email,
            message: res.message || 'Verification email sent. Check your inbox.',
            messageType: 'success',
          });
          return;
        }
        if (res.token) setStoredAuthToken(res.token);
        await refreshAuthState();
        closeAuthModal();
      } catch (err) {
        if (err.code === 'RATE_LIMITED' || err.status === 429) {
          startFirebaseCooldown();
          setAuthAlert(`${err.message} (Cooldown timer started: ${formatCooldownMmSs(getRemainingCooldownMs())})`, 'error');
        } else {
          setAuthAlert(err.message || 'Could not create account.', 'error');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Create account';
        }
      }
    });
  }

  const resendBtn = bodyEl.querySelector('#fp-auth-resend-btn');
  if (resendBtn) {
    resendBtn.addEventListener('click', async () => {
      resendBtn.disabled = true;
      resendBtn.textContent = 'Sending verification email...';
      setAuthAlert('');
      try {
        const res = await resendVerificationEmail({
          email: pendingVerify.email,
          password: pendingVerify.password,
          pendingToken: pendingVerify.pendingToken,
        });
        recordVerificationSent();
        setAuthAlert(res.message || 'Verification email sent. Please check your inbox and spam folder.', 'success');
      } catch (err) {
        if (err.code === 'RATE_LIMITED' || err.status === 429) {
          startFirebaseCooldown();
          setAuthAlert(`${err.message} (Cooldown timer started: ${formatCooldownMmSs(getRemainingCooldownMs())})`, 'error');
        } else {
          setAuthAlert(err.message || 'Failed to resend verification email. Try signing in again.', 'error');
        }
      } finally {
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend verification email';
      }
    });
  }

  const resetForm = bodyEl.querySelector('#fp-auth-reset-form');
  if (resetForm) {
    resetForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = resetForm.email.value.trim();
      const submitBtn = bodyEl.querySelector('#fp-auth-submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending reset link...';
      setAuthAlert('');
      try {
        const res = await requestPasswordReset({ email });
        setAuthAlert(res.message || 'If an account exists for that email, a password reset link has been sent.', 'success');
      } catch (err) {
        setAuthAlert(err.message || 'Could not send password reset email.', 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send reset email';
      }
    });
  }
}

export function openAuthModal(initialView = 'signin', options = {}) {
  const modal = ensureAuthModal();
  renderModalView(initialView, options);
  modal.hidden = false;
  const firstInput = modal.querySelector('input');
  if (firstInput) setTimeout(() => firstInput.focus(), 30);
}

export async function handleSignOut() {
  try {
    await logoutUser();
  } catch {
    // Ignore backend sign-out error and clear local token
  }
  setStoredAuthToken('');
  setGuestModeChosen(true);
  pendingVerify = { email: '', password: '', pendingToken: '' };
  await refreshAuthState();
}

function renderAccountWidgets() {
  const dashTopActions = document.querySelector('.dash-topbar__actions');
  let topBar = document.getElementById('fp-top-auth-bar');

  if (!topBar) {
    topBar = document.createElement('div');
    topBar.id = 'fp-top-auth-bar';
    if (dashTopActions) {
      topBar.className = 'fp-top-auth-bar fp-top-auth-bar--inline';
      dashTopActions.appendChild(topBar);
    } else {
      topBar.className = 'fp-top-auth-bar';
      document.body.appendChild(topBar);
    }
  }

  if (authState.emailVerified && authState.user) {
    topBar.innerHTML = `
      <div class="fp-account-status fp-account-status--verified">
        <span class="fp-account-dot" aria-hidden="true"></span>
        <span class="fp-account-email" title="${escapeHtml(authState.user.email)}">${escapeHtml(authState.user.email)}</span>
      </div>
      <button type="button" class="btn btn--ghost btn--sm" data-auth-action="signout">Sign out</button>
    `;
  } else {
    topBar.innerHTML = `
      <div class="fp-account-status fp-account-status--guest">
        <span class="fp-account-dot" aria-hidden="true"></span>
        <span class="fp-account-email">Guest Mode</span>
      </div>
      <div class="fp-account-actions">
        <button type="button" class="btn btn--secondary btn--sm" data-auth-action="signin">Sign in</button>
        <button type="button" class="btn btn--primary btn--sm" data-auth-action="signup">Sign up</button>
      </div>
    `;
  }

  topBar.querySelector('[data-auth-action="signin"]')?.addEventListener('click', () => openAuthModal('signin'));
  topBar.querySelector('[data-auth-action="signup"]')?.addEventListener('click', () => openAuthModal('signup'));
  topBar.querySelector('[data-auth-action="signout"]')?.addEventListener('click', () => handleSignOut());

  // Mobile header dropdown box for Sign in / Sign up / Account
  const mobileBar = document.querySelector('.app-mobile-bar, .dash-mobile-bar');
  if (mobileBar) {
    let mobileActions = mobileBar.querySelector('.fp-mobile-auth-actions');
    if (!mobileActions) {
      mobileActions = document.createElement('div');
      mobileActions.className = 'fp-mobile-auth-actions';
      mobileBar.appendChild(mobileActions);

      document.addEventListener('click', (e) => {
        const menu = mobileActions.querySelector('#fp-mobile-auth-menu');
        const trigger = mobileActions.querySelector('#fp-mobile-auth-trigger');
        if (menu && !menu.hidden && !mobileActions.contains(e.target)) {
          menu.hidden = true;
          trigger?.setAttribute('aria-expanded', 'false');
        }
      });
    }

    const isVerified = Boolean(authState.emailVerified && authState.user);
    const dotClass = isVerified ? 'fp-account-status--verified' : 'fp-account-status--guest';
    const labelText = isVerified ? 'Account' : 'Sign in';

    mobileActions.innerHTML = `
      <div class="fp-mobile-dropdown ${dotClass}">
        <button type="button" id="fp-mobile-auth-trigger" class="btn btn--secondary btn--sm fp-mobile-dropdown__btn" aria-expanded="false" aria-haspopup="menu">
          <span class="fp-account-dot" aria-hidden="true"></span>
          <span>${labelText}</span>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        <div id="fp-mobile-auth-menu" class="fp-mobile-dropdown__menu" role="menu" hidden>
          ${isVerified
            ? `
              <div class="fp-mobile-dropdown__status" title="${escapeHtml(authState.user.email)}">${escapeHtml(authState.user.email)}</div>
              <button type="button" class="btn btn--ghost btn--sm fp-mobile-dropdown__item" data-mobile-auth="signout" role="menuitem">Sign out</button>
            `
            : `
              <div class="fp-mobile-dropdown__status">Guest Mode (Analyze only)</div>
              <button type="button" class="btn btn--secondary btn--sm fp-mobile-dropdown__item" data-mobile-auth="signin" role="menuitem">Sign in</button>
              <button type="button" class="btn btn--primary btn--sm fp-mobile-dropdown__item" data-mobile-auth="signup" role="menuitem">Sign up</button>
            `
          }
        </div>
      </div>
    `;

    const trigger = mobileActions.querySelector('#fp-mobile-auth-trigger');
    const menu = mobileActions.querySelector('#fp-mobile-auth-menu');
    trigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      trigger.setAttribute('aria-expanded', String(willOpen));
    });

    const closeMenu = () => {
      if (menu) menu.hidden = true;
      trigger?.setAttribute('aria-expanded', 'false');
    };

    mobileActions.querySelector('[data-mobile-auth="signin"]')?.addEventListener('click', () => {
      closeMenu();
      openAuthModal('signin');
    });
    mobileActions.querySelector('[data-mobile-auth="signup"]')?.addEventListener('click', () => {
      closeMenu();
      openAuthModal('signup');
    });
    mobileActions.querySelector('[data-mobile-auth="signout"]')?.addEventListener('click', () => {
      closeMenu();
      handleSignOut();
    });
  }
}

function ensureCreditsFooter() {
  if (document.getElementById('fp-credits-footer')) return;
  const host =
    document.querySelector('.app-main') ||
    document.querySelector('.dash-main') ||
    document.body;
  const footer = document.createElement('footer');
  footer.id = 'fp-credits-footer';
  footer.className = 'fp-credits-footer';
  footer.innerHTML = `
    <div class="fp-credits-footer__inner">
      <p class="fp-credits-footer__line"><strong>Designed by</strong> DEEPAK MADDURI, MANOJ VARMA MUDUNURI, PREMCHAND PAILA, VIJAY SANTHOSH PACHIPALA, ASHISH KUMAR MOGILIGIDDE.</p>
      <p class="fp-credits-footer__line"><strong>Implementation by</strong> GOOGLE AI.</p>
    </div>
  `;
  host.appendChild(footer);
}

export async function initAuthUi({ onAuthResolved } = {}) {
  if (typeof onAuthResolved === 'function') {
    resolvedCallbacks.add(onAuthResolved);
  }
  ensureAuthModal();
  ensureBottomLeftTimerWidget();
  ensureCreditsFooter();
  const state = await refreshAuthState();
  return state;
}
