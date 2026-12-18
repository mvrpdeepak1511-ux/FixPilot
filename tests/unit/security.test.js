import { describe, expect, it } from 'vitest';
import {
  sanitizeHeaders,
  sanitizeObject,
  sanitizeStackTrace,
  sanitizeText,
  sanitizeUrl,
} from '../../backend/security/dataSanitizer.js';
import {
  createBrowserRequestGuard,
  evaluateTargetPolicy,
  validateOutboundUrl,
} from '../../backend/security/requestPolicy.js';
import {
  isBlockedIp,
  isLoopbackIp,
  UrlValidationError,
  validateTargetUrl,
} from '../../backend/security/urlValidator.js';

const publicDnsLookup = async () => [{ address: '93.184.216.34', family: 4 }];

describe('urlValidator & SSRF protection', () => {
  it('detects loopback and private/link-local/metadata IP ranges accurately', () => {
    expect(isLoopbackIp('127.0.0.1')).toBe(true);
    expect(isLoopbackIp('127.10.20.30')).toBe(true);
    expect(isLoopbackIp('::1')).toBe(true);
    expect(isLoopbackIp('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackIp('8.8.8.8')).toBe(false);

    expect(isBlockedIp('0.0.0.0')).toBe(true);
    expect(isBlockedIp('10.0.0.5')).toBe(true);
    expect(isBlockedIp('172.16.0.1')).toBe(true);
    expect(isBlockedIp('172.31.255.254')).toBe(true);
    expect(isBlockedIp('172.32.0.1')).toBe(false);
    expect(isBlockedIp('192.168.1.10')).toBe(true);
    expect(isBlockedIp('169.254.169.254')).toBe(true);
    expect(isBlockedIp('fc00::1')).toBe(true);
    expect(isBlockedIp('fe80::1')).toBe(true);
    expect(isBlockedIp('93.184.216.34')).toBe(false);
  });

  it('rejects non-HTTP(S) schemes, malformed URLs, and embedded credentials', async () => {
    await expect(validateTargetUrl('')).rejects.toThrow(UrlValidationError);
    await expect(validateTargetUrl('not-a-url')).rejects.toMatchObject({ code: 'MALFORMED_URL' });
    await expect(validateTargetUrl('file:///etc/passwd')).rejects.toMatchObject({ code: 'UNSUPPORTED_PROTOCOL' });
    await expect(validateTargetUrl('javascript:alert(1)')).rejects.toMatchObject({ code: 'UNSUPPORTED_PROTOCOL' });
    await expect(validateTargetUrl('data:text/html,<h1>x</h1>')).rejects.toMatchObject({ code: 'UNSUPPORTED_PROTOCOL' });
    await expect(validateTargetUrl('https://user:pass@example.com')).rejects.toMatchObject({ code: 'CREDENTIALS_IN_URL' });
  });

  it('blocks SSRF against metadata services, private networks, DNS rebinding, and FixPilot own port', async () => {
    await expect(validateTargetUrl('http://metadata.google.internal/computeMetadata/v1/')).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
      statusCode: 403,
    });
    await expect(validateTargetUrl('http://169.254.169.254/latest/meta-data/')).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
      statusCode: 403,
    });
    await expect(validateTargetUrl('http://10.0.0.1/admin')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(validateTargetUrl('http://192.168.1.1/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(validateTargetUrl('http://[::ffff:127.0.0.1]:8080/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    // FixPilot's own server port is always blocked
    await expect(
      validateTargetUrl('http://localhost:3000/api/health', { selfPort: 3000, allowLocalDemo: true })
    ).rejects.toMatchObject({ code: 'SSRF_SELF_TARGET', statusCode: 403 });

    // DNS rebinding to private IP
    await expect(
      validateTargetUrl('https://rebind.evil.test/', {
        dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
        authorizedDomains: [],
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 403 });
  });

  it('allows public HTTPS URLs and authorized DemoStore target', async () => {
    const publicRes = await validateTargetUrl('https://example.com/pricing', {
      dnsLookup: publicDnsLookup,
      authorizedDomains: [],
    });
    expect(publicRes.isDemoTarget).toBe(false);
    expect(publicRes.isAuthorizedLocal).toBe(false);

    const publicPolicy = evaluateTargetPolicy(publicRes, {
      authorizedDomains: [],
      passiveExternalMode: true,
    });
    expect(publicPolicy.isPassiveExternal).toBe(true);
    expect(publicPolicy.allowInteractiveTesting).toBe(false);

    const demoRes = await validateTargetUrl('http://localhost:4000/', {
      selfPort: 3000,
      demoPort: 4000,
      demoStoreUrl: 'http://localhost:4000',
      allowLocalDemo: true,
      dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    expect(demoRes.isDemoTarget).toBe(true);
    expect(demoRes.isAuthorizedLocal).toBe(true);

    const demoPolicy = evaluateTargetPolicy(demoRes, {
      demoPort: 4000,
      demoStoreUrl: 'http://localhost:4000',
      allowLocalDemo: true,
      passiveExternalMode: true,
    });
    expect(demoPolicy.isPassiveExternal).toBe(false);
    expect(demoPolicy.allowInteractiveTesting).toBe(true);
  });

  it('validates outbound URLs and browser request guard', async () => {
    const blocked = await validateOutboundUrl('http://192.168.0.1/secret');
    expect(blocked.allowed).toBe(false);

    const guard = createBrowserRequestGuard({
      selfPort: 3000,
      demoPort: 4000,
      demoStoreUrl: 'http://localhost:4000',
      allowLocalDemo: true,
      dnsLookup: publicDnsLookup,
    });

    expect((await guard('data:image/png;base64,AAA', 'image')).allowed).toBe(true);
    expect((await guard('data:text/html,<h1>x</h1>', 'document')).allowed).toBe(false);
    expect((await guard('http://localhost:3000/api/scans', 'xhr')).allowed).toBe(false);
    expect((await guard('http://169.254.169.254/latest/meta-data/', 'fetch')).allowed).toBe(false);
    expect((await guard('https://example.com/app.js', 'script')).allowed).toBe(true);
  });
});

describe('dataSanitizer', () => {
  it('redacts sensitive query parameters and credentials in URLs', () => {
    const cleaned = sanitizeUrl(
      'https://alice:s3cr3t@example.com/callback?token=abc123&page=home&api_key=xyz999'
    );
    expect(cleaned).not.toContain('alice');
    expect(cleaned).not.toContain('s3cr3t');
    expect(cleaned).not.toContain('abc123');
    expect(cleaned).not.toContain('xyz999');
    expect(cleaned).toContain('token=REDACTED');
    expect(cleaned).toContain('api_key=REDACTED');
    expect(cleaned).toContain('page=home');
  });

  it('strips sensitive headers and preserves safe headers', () => {
    const result = sanitizeHeaders({
      Authorization: 'Bearer secret_jwt_token_value',
      Cookie: 'fixpilot_session=abcdef',
      'Set-Cookie': 'sid=12345',
      'X-Api-Key': 'key123',
      'X-FixPilot-Token': 'tok123',
      'Content-Type': 'application/json',
    });

    expect(result).toEqual({
      'Content-Type': 'application/json',
    });
  });

  it('redacts bearer tokens, JWTs, API keys, and secrets from text & stack traces', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const raw = `Error calling API: Authorization: Bearer mySecretToken123\nJWT=${jwt}\nKey=AIzaSyDummyGoogleApiKey1234567890\nsk-live1234567890abcdef`;
    const clean = sanitizeText(raw);
    const cleanStack = sanitizeStackTrace(raw);

    expect(clean).not.toContain('mySecretToken123');
    expect(clean).not.toContain(jwt);
    expect(clean).not.toContain('AIzaSyDummyGoogleApiKey1234567890');
    expect(clean).not.toContain('sk-live1234567890abcdef');
    expect(cleanStack).toContain('[REDACTED]');
  });

  it('sanitizes nested objects and handles circular references safely', () => {
    const obj = {
      url: 'https://example.com/?session=secret123&view=1',
      headers: { Authorization: 'Bearer topsecret', Accept: 'application/json' },
      password: 'hunter2',
      message: 'Failed on https://example.com/auth?token=mysecrettoken',
    };
    obj.self = obj;

    const clean = sanitizeObject(obj);
    expect(clean.password).toBeUndefined();
    expect(clean.headers.Authorization).toBeUndefined();
    expect(clean.headers.Accept).toBe('application/json');
    expect(clean.url).toContain('session=REDACTED');
    expect(clean.message).not.toContain('mysecrettoken');
    expect(clean.self).toBe('[Circular]');
  });
});
