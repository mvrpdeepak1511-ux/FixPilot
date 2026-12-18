import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT_DIR } from '../../backend/config/environment.js';
import { createDemoStoreApp } from '../../demo-store/server.js';

let server;
let baseUrl;

beforeAll(async () => {
  const app = createDemoStoreApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('DemoStore integration', () => {
  it('serves healthy control endpoints and valid product SVG assets', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.status).toBe('ok');
    expect(healthJson.service).toBe('demo-store');

    const homeRes = await fetch(`${baseUrl}/`);
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain('NovaGear Store');
    expect(homeHtml).toContain('/clearance-vault');
    expect(homeHtml).toContain('/assets/missing-headphones.png');
    expect(homeHtml).toContain('id="checkout-btn"');
    expect(homeHtml).toContain('id="contact-form"');
    expect(homeHtml).toContain('specs-wide-strip');

    const aboutRes = await fetch(`${baseUrl}/about.html`);
    expect(aboutRes.status).toBe(200);

    const newsletterOk = await fetch(`${baseUrl}/api/newsletter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'qa@fixpilot.local' }),
    });
    expect(newsletterOk.status).toBe(200);
    const nlData = await newsletterOk.json();
    expect(nlData.ok).toBe(true);

    const newsletterBad = await fetch(`${baseUrl}/api/newsletter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'invalid' }),
    });
    expect(newsletterBad.status).toBe(400);

    const configRaw = await fs.readFile(path.join(ROOT_DIR, 'demo-store', 'test-config.json'), 'utf8');
    const config = JSON.parse(configRaw);
    expect(config.defects).toHaveLength(9);

    for (const imgPath of config.healthyControls.images) {
      const imgRes = await fetch(`${baseUrl}${imgPath}`);
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get('content-type')).toContain('image/svg+xml');
    }
  });

  it('reproduces all server-side intentional defects (404 link, 404 image, 500 contact, 503 featured API, ~2600ms slow CSS)', async () => {
    const brokenNav = await fetch(`${baseUrl}/clearance-vault`);
    expect(brokenNav.status).toBe(404);

    const brokenImg = await fetch(`${baseUrl}/assets/missing-headphones.png`);
    expect(brokenImg.status).toBe(404);

    const featuredApi = await fetch(`${baseUrl}/api/products/featured`);
    expect(featuredApi.status).toBe(503);
    const featuredJson = await featuredApi.json();
    expect(featuredJson.code).toBe('FEATURED_CATALOG_UNAVAILABLE');

    const contactRes = await fetch(`${baseUrl}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'QA Engineer',
        email: 'qa@fixpilot.local',
        subject: 'Order issue',
        message: 'Testing contact 500 defect',
      }),
    });
    expect(contactRes.status).toBe(500);
    const contactJson = await contactRes.json();
    expect(contactJson.code).toBe('CONTACT_RELAY_ERROR');

    const start = Date.now();
    const slowCss = await fetch(`${baseUrl}/api/assets/slow-promo.css`);
    const elapsedMs = Date.now() - start;
    expect(slowCss.status).toBe(200);
    expect(slowCss.headers.get('content-type')).toContain('text/css');
    expect(elapsedMs).toBeGreaterThanOrEqual(2400);
  });
});
