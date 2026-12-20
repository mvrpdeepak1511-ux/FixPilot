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
          <input type="password" name="password" required minlength="6" autocomplete="new-password" placeholder="Create a strong password" />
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
          <input type="password" name="password" required autocomplete="current-password" placeholder="Enter your password" />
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
        setAuthAlert(err.message || 'Could not create account.', 'error');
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
        setAuthAlert(res.message || 'Verification email sent. Please check your inbox and spam folder.', 'success');
      } catch (err) {
        setAuthAlert(err.message || 'Failed to resend verification email. Try signing in again.', 'error');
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
  const targets = [
    document.querySelector('.app-sidebar__footer'),
    document.querySelector('.dash-sidebar__footer'),
  ].filter(Boolean);

  for (const footer of targets) {
    let widget = footer.querySelector('.fp-account-widget');
    if (!widget) {
      widget = document.createElement('div');
      widget.className = 'fp-account-widget';
      footer.appendChild(widget);
    }

    if (authState.emailVerified && authState.user) {
      widget.innerHTML = `
        <div class="fp-account-status fp-account-status--verified">
          <span class="fp-account-dot" aria-hidden="true"></span>
          <span class="fp-account-email" title="${escapeHtml(authState.user.email)}">${escapeHtml(authState.user.email)}</span>
        </div>
        <button type="button" class="btn btn--ghost btn--sm fp-account-btn" data-auth-action="signout">Sign out</button>
      `;
    } else {
      const modeNote = isGuestModeChosen() ? 'Guest Mode' : 'Guest Mode';
      widget.innerHTML = `
        <div class="fp-account-status fp-account-status--guest">
          <span class="fp-account-dot" aria-hidden="true"></span>
          <span class="fp-account-email">${modeNote} (Analyze only)</span>
        </div>
        <div class="fp-account-actions">
          <button type="button" class="btn btn--secondary btn--sm fp-account-btn" data-auth-action="signin">Sign in</button>
          <button type="button" class="btn btn--primary btn--sm fp-account-btn" data-auth-action="signup">Sign up</button>
        </div>
      `;
    }

    const signInBtn = widget.querySelector('[data-auth-action="signin"]');
    if (signInBtn) {
      signInBtn.addEventListener('click', () => openAuthModal('signin'));
    }
    const signUpBtn = widget.querySelector('[data-auth-action="signup"]');
    if (signUpBtn) {
      signUpBtn.addEventListener('click', () => openAuthModal('signup'));
    }
    const signOutBtn = widget.querySelector('[data-auth-action="signout"]');
    if (signOutBtn) {
      signOutBtn.addEventListener('click', () => handleSignOut());
    }
  }

  // Also keep mobile bar quick Sign in / Sign up / Account buttons synced if mobile bar exists
  const mobileBar = document.querySelector('.app-mobile-bar, .dash-mobile-bar');
  if (mobileBar) {
    let mobileActions = mobileBar.querySelector('.fp-mobile-auth-actions');
    if (!mobileActions) {
      mobileActions = document.createElement('div');
      mobileActions.className = 'fp-mobile-auth-actions';
      mobileBar.appendChild(mobileActions);
    }
    if (authState.emailVerified && authState.user) {
      mobileActions.innerHTML = `<button type="button" class="btn btn--secondary btn--sm" data-mobile-auth="signout">Sign out</button>`;
      mobileActions.querySelector('[data-mobile-auth="signout"]').onclick = () => handleSignOut();
    } else {
      mobileActions.innerHTML = `
        <button type="button" class="btn btn--secondary btn--sm" data-mobile-auth="signin">Sign in</button>
        <button type="button" class="btn btn--primary btn--sm" data-mobile-auth="signup">Sign up</button>
      `;
      mobileActions.querySelector('[data-mobile-auth="signin"]').onclick = () => openAuthModal('signin');
      mobileActions.querySelector('[data-mobile-auth="signup"]').onclick = () => openAuthModal('signup');
    }
  }
}

export async function initAuthUi({ onAuthResolved } = {}) {
  if (typeof onAuthResolved === 'function') {
    resolvedCallbacks.add(onAuthResolved);
  }
  ensureAuthModal();
  const state = await refreshAuthState();
  return state;
}
