const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-fixpilot-token',
  'x-csrf-token',
  'x-xsrf-token',
]);

const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'auth',
  'apikey',
  'api_key',
  'key',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'session',
  'sessionid',
  'session_id',
  'sessiontoken',
  'sid',
  'jwt',
  'signature',
  'sig',
  'code',
]);

const SENSITIVE_KEY_PATTERN = /^(authorization|cookie|set-cookie|password|passwd|pwd|secret|client_secret|apikey|api_key|sessiontoken|session_token|access_token|refresh_token|id_token|x-api-key|x-fixpilot-token)$/i;

const QUERY_PARAM_REGEX = /([?&](?:token|access_token|refresh_token|id_token|auth|apikey|api_key|key|secret|client_secret|password|passwd|pwd|session|sessionid|session_id|sessiontoken|sid|jwt|signature|sig|code)=)([^&\s#'"]+)/gi;

/**
 * Redacts sensitive query parameters and embedded credentials from a URL string.
 * @param {string} rawUrl
 * @returns {string}
 */
export function sanitizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return '';
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
    }
    for (const [paramName] of parsed.searchParams.entries()) {
      if (SENSITIVE_QUERY_PARAMS.has(paramName.toLowerCase())) {
        parsed.searchParams.set(paramName, 'REDACTED');
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl
      .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, '//REDACTED:REDACTED@')
      .replace(QUERY_PARAM_REGEX, '$1REDACTED');
  }
}

/**
 * Strips sensitive authentication, cookie, and API key headers from a header map.
 * @param {Record<string, unknown>} headers
 * @returns {Record<string, string>}
 */
export function sanitizeHeaders(headers) {
  if (!headers || typeof headers !== 'object') {
    return {};
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (SENSITIVE_HEADER_NAMES.has(lower)) {
      continue;
    }
    if (value !== undefined && value !== null) {
      sanitized[key] = sanitizeText(String(value));
    }
  }
  return sanitized;
}

/**
 * Redacts bearer tokens, API keys, JWTs, auth headers, and sensitive query parameters from text or stack traces.
 * @param {string} text
 * @param {number} [maxLength=4000]
 * @returns {string}
 */
export function sanitizeText(text, maxLength = 4000) {
  if (typeof text !== 'string') {
    return '';
  }

  let output = text
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\b((?:authorization|cookie|set-cookie|x-api-key|x-fixpilot-token)\s*:\s*)([^\r\n]+)/gi, '$1[REDACTED]')
    .replace(QUERY_PARAM_REGEX, '$1REDACTED');

  if (maxLength > 0 && output.length > maxLength) {
    output = `${output.slice(0, maxLength - 3)}...`;
  }
  return output;
}

/**
 * Alias for sanitizing error stack traces before logging or storing in reports.
 * @param {string} stack
 * @returns {string}
 */
export function sanitizeStackTrace(stack) {
  return sanitizeText(stack, 6000);
}

/**
 * Recursively sanitizes an object/array, stripping sensitive headers and redacting tokens/secrets.
 * @param {unknown} value
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
export function sanitizeObject(value, seen = new WeakSet()) {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return sanitizeText(value);
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeObject(item, seen));
  }

  const result = {};
  for (const [key, val] of Object.entries(value)) {
    const lowerKey = key.toLowerCase();
    if (lowerKey === 'headers' && val && typeof val === 'object' && !Array.isArray(val)) {
      result[key] = sanitizeHeaders(val);
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if ((lowerKey === 'url' || lowerKey === 'href' || lowerKey.endsWith('url')) && typeof val === 'string') {
      result[key] = sanitizeUrl(val);
      continue;
    }
    result[key] = sanitizeObject(val, seen);
  }
  return result;
}

export { SENSITIVE_HEADER_NAMES, SENSITIVE_QUERY_PARAMS };
