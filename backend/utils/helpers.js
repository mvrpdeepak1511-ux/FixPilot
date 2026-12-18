import crypto from 'node:crypto';

export function generateId(prefix = 'scan') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function generateSessionToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function safeUrlOrigin(rawUrl) {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return '';
  }
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function sanitizeFilename(name) {
  return String(name || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function truncateString(str, maxLength = 500) {
  if (typeof str !== 'string') return '';
  if (str.length <= maxLength) return str;
  return `${str.slice(0, maxLength - 3)}...`;
}

export function isAbortError(err) {
  return Boolean(
    err &&
      (err.name === 'AbortError' ||
        err.code === 'SCAN_CANCELLED' ||
        String(err.message || '').includes('cancelled'))
  );
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Operation cancelled');
      err.code = 'SCAN_CANCELLED';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      const err = new Error('Operation cancelled');
      err.code = 'SCAN_CANCELLED';
      reject(err);
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
