import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDemoStoreApp } from '../../demo-store/server.js';

let demoServer;
let demoUrl;
let appServer;
let appUrl;
let resetManagerForTests;

beforeAll(async () => {
  const demoApp = createDemoStoreApp();
  await new Promise((resolve) => {
    demoServer = demoApp.listen(0, '127.0.0.1', resolve);
  });
  const demoAddr = demoServer.address();
  demoUrl = `http://127.0.0.1:${demoAddr.port}`;

  // Configure isolated environment and reset modules so backend/config/environment.js picks up ephemeral demo port
  process.env.DEMO_PORT = String(demoAddr.port);
  process.env.DEMO_STORE_URL = demoUrl;
  process.env.ALLOW_LOCAL_DEMO = 'true';
  process.env.SCAN_CREATE_RATE_LIMIT_MAX = '100';
  process.env.RATE_LIMIT_MAX_REQUESTS = '500';
  process.env.AI_ENABLED = 'false';

  vi.resetModules();
  const { createApp } = await import('../../backend/server.js');
  const scanManager = await import('../../backend/services/scanManager.js');
  resetManagerForTests = scanManager.resetManagerForTests;

  const app = createApp();
  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', resolve);
  });
  const appAddr = appServer.address();
  appUrl = `http://127.0.0.1:${appAddr.port}`;
});

afterAll(async () => {
  if (typeof resetManagerForTests === 'function') {
    resetManagerForTests();
  }
  if (appServer) {
    await new Promise((resolve) => appServer.close(resolve));
  }
  if (demoServer) {
    await new Promise((resolve) => demoServer.close(resolve));
  }
});

async function readSseUntilTerminal(url, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('SSE read timeout')), timeoutMs);

  try {
    const res = await fetch(url, {
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events = [];

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';

      for (const frame of frames) {
        const lines = frame.split('\n');
        let eventName = 'message';
        let id = null;
        let dataStr = '';
        for (const line of lines) {
          if (line.startsWith('id:')) id = line.slice(3).trim();
          else if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        const data = JSON.parse(dataStr);
        events.push({ id, event: eventName, data });

        if (
          eventName === 'scan:complete' ||
          eventName === 'scan:cancelled' ||
          (eventName === 'scan:error' && data.fatal !== false)
        ) {
          await reader.cancel();
          return events;
        }
      }
    }
    return events;
  } finally {
    clearTimeout(timer);
  }
}

describe('FixPilot REST API & SSE integration', () => {
  it('returns /api/health, serves frontend pages, and returns 404 JSON for unknown API routes', async () => {
    const healthRes = await fetch(`${appUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.service).toBe('fixpilot');
    expect(health.config.allowLocalDemo).toBe(true);

    for (const page of ['/', '/index.html', '/scan.html', '/dashboard.html', '/history.html', '/repair.html']) {
      const pageRes = await fetch(`${appUrl}${page}`);
      expect(pageRes.status).toBe(200);
    }

    const unknownApi = await fetch(`${appUrl}/api/does-not-exist`);
    expect(unknownApi.status).toBe(404);
    const errJson = await unknownApi.json();
    expect(errJson.error).toBeDefined();
  });

  it('rejects invalid payloads, unauthorized requests, repair mode, and SSRF targets', async () => {
    const missingAuth = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com', authorized: false }),
    });
    expect(missingAuth.status).toBe(400);

    const repairMode = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com', authorized: true, mode: 'repair' }),
    });
    expect(repairMode.status).toBe(400);
    const repairJson = await repairMode.json();
    expect(repairJson.error.code).toBe('MODE_NOT_AVAILABLE');

    const badScheme = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'javascript:alert(1)', authorized: true }),
    });
    expect(badScheme.status).toBe(400);

    const ssrfMeta = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/', authorized: true }),
    });
    expect(ssrfMeta.status).toBe(403);
    expect((await ssrfMeta.json()).error.code).toBe('SSRF_BLOCKED');

    const ssrfPrivate = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://192.168.1.50/', authorized: true }),
    });
    expect(ssrfPrivate.status).toBe(403);

    const ssrfSelf = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://localhost:3000/api/health', authorized: true }),
    });
    expect(ssrfSelf.status).toBe(403);
    expect((await ssrfSelf.json()).error.code).toBe('SSRF_SELF_TARGET');
  });

  it('runs a full DemoStore scan with ownership checks, SSE streaming, report JSON export, diagnosis retry, and PNG screenshots', async () => {
    const createRes = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: '', authorized: true, mode: 'analyze', useDemo: true }),
    });
    expect(createRes.status).toBe(201);

    const setCookie = createRes.headers.get('set-cookie') || '';
    expect(setCookie).toContain('fixpilot_session=');
    const cookiePair = setCookie.split(';')[0];

    const created = await createRes.json();
    expect(created.scanId).toMatch(/^scan_/);
    expect(created.sessionToken).toBeTruthy();
    expect(created.isDemoTarget).toBe(true);
    expect(created.isPassiveExternal).toBe(false);

    // Ownership checks: no credentials -> 403, wrong token -> 403
    const unauthStatus = await fetch(`${appUrl}/api/scans/${created.scanId}`);
    expect(unauthStatus.status).toBe(403);

    const wrongTokenStatus = await fetch(`${appUrl}/api/scans/${created.scanId}`, {
      headers: { 'X-FixPilot-Token': 'wrong-token-value' },
    });
    expect(wrongTokenStatus.status).toBe(403);

    // Authorized via header and cookie
    const headerStatus = await fetch(`${appUrl}/api/scans/${created.scanId}`, {
      headers: { 'X-FixPilot-Token': created.sessionToken },
    });
    expect(headerStatus.status).toBe(200);

    const cookieStatus = await fetch(`${appUrl}/api/scans/${created.scanId}`, {
      headers: { Cookie: cookiePair },
    });
    expect(cookieStatus.status).toBe(200);

    // Stream SSE until scan:complete
    const events = await readSseUntilTerminal(
      `${appUrl}/api/scans/${created.scanId}/events?token=${encodeURIComponent(created.sessionToken)}`,
      60000
    );
    const eventNames = events.map((e) => e.event);
    expect(eventNames).toContain('scan:snapshot');
    expect(eventNames).toContain('scan:stage');
    expect(eventNames).toContain('scan:module_complete');
    expect(eventNames).toContain('scan:issue');
    expect(eventNames).toContain('scan:complete');

    // Fetch JSON report
    const reportRes = await fetch(`${appUrl}/api/scans/${created.scanId}/report`, {
      headers: { 'X-FixPilot-Token': created.sessionToken },
    });
    expect(reportRes.status).toBe(200);
    const report = await reportRes.json();
    expect(report.scanId).toBe(created.scanId);
    expect(report.status).toBe('COMPLETED');
    expect(report.health.insufficientData).toBe(false);
    expect(report.health.overallScore).toBeGreaterThanOrEqual(0);
    expect(report.health.overallScore).toBeLessThanOrEqual(100);
    expect(report.performance.isLaboratoryMeasurement).toBe(true);
    expect(report.issues.length).toBeGreaterThanOrEqual(9);

    // Download JSON export
    const downloadRes = await fetch(
      `${appUrl}/api/scans/${created.scanId}/report?download=true&token=${encodeURIComponent(created.sessionToken)}`
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-disposition')).toContain(`fixpilot-report-${created.scanId}.json`);

    // Retry AI diagnosis
    const retryRes = await fetch(`${appUrl}/api/scans/${created.scanId}/diagnosis`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FixPilot-Token': created.sessionToken,
      },
      body: JSON.stringify({ force: true }),
    });
    expect(retryRes.status).toBe(200);
    const retryData = await retryRes.json();
    expect(retryData.aiDiagnosis).toBeDefined();
    expect(retryData.aiDiagnosis.executiveSummary.length).toBeGreaterThan(10);

    // Fetch captured screenshot PNG
    expect(report.screenshots.length).toBeGreaterThanOrEqual(3);
    const firstShot = report.screenshots[0];
    const shotRes = await fetch(
      `${appUrl}/api/scans/${created.scanId}/screenshots/${encodeURIComponent(firstShot.filename)}?token=${encodeURIComponent(created.sessionToken)}`
    );
    expect(shotRes.status).toBe(200);
    expect(shotRes.headers.get('content-type')).toContain('image/png');
    const pngBytes = new Uint8Array(await shotRes.arrayBuffer());
    // PNG magic header: 89 50 4E 47
    expect(pngBytes[0]).toBe(0x89);
    expect(pngBytes[1]).toBe(0x50);
    expect(pngBytes[2]).toBe(0x4e);
    expect(pngBytes[3]).toBe(0x47);
  }, 60000);

  it('cancels an active scan cleanly and rejects report retrieval', async () => {
    const createRes = await fetch(`${appUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: demoUrl, authorized: true, mode: 'analyze', useDemo: false }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();

    const cancelRes = await fetch(`${appUrl}/api/scans/${created.scanId}/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FixPilot-Token': created.sessionToken,
      },
    });
    expect(cancelRes.status).toBe(200);
    const cancelData = await cancelRes.json();
    expect(cancelData.scanId).toBe(created.scanId);

    const events = await readSseUntilTerminal(
      `${appUrl}/api/scans/${created.scanId}/events?token=${encodeURIComponent(created.sessionToken)}`,
      20000
    );
    expect(events.some((e) => e.event === 'scan:cancelled')).toBe(true);

    const statusRes = await fetch(`${appUrl}/api/scans/${created.scanId}`, {
      headers: { 'X-FixPilot-Token': created.sessionToken },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.status).toBe('CANCELLED');

    const reportRes = await fetch(`${appUrl}/api/scans/${created.scanId}/report`, {
      headers: { 'X-FixPilot-Token': created.sessionToken },
    });
    expect(reportRes.status).toBe(409);
    const reportErr = await reportRes.json();
    expect(reportErr.error.code).toBe('REPORT_UNAVAILABLE');
  }, 30000);
});
