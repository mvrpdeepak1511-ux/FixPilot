import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDemoStoreApp } from '../../demo-store/server.js';

const ARTIFACT_DIR =
  'C:\\Users\\Paila Premchand\\.gemini\\antigravity\\brain\\504cf1a3-00b9-470e-b140-0642dc4fe422';

let demoServer;
let demoUrl;
let appServer;
let appUrl;
let browser;
let launchBrowser;
let closeBrowser;
let resetManagerForTests;

beforeAll(async () => {
  await fs.mkdir(ARTIFACT_DIR, { recursive: true });

  const demoApp = createDemoStoreApp();
  await new Promise((resolve) => {
    demoServer = demoApp.listen(0, '127.0.0.1', resolve);
  });
  const demoAddr = demoServer.address();
  demoUrl = `http://127.0.0.1:${demoAddr.port}`;

  process.env.DEMO_PORT = String(demoAddr.port);
  process.env.DEMO_STORE_URL = demoUrl;
  process.env.ALLOW_LOCAL_DEMO = 'true';
  process.env.SCAN_CREATE_RATE_LIMIT_MAX = '100';
  process.env.RATE_LIMIT_MAX_REQUESTS = '500';
  process.env.AI_ENABLED = 'false';

  vi.resetModules();
  const { createApp } = await import('../../backend/server.js');
  const browserMgr = await import('../../backend/services/browserManager.js');
  const scanMgr = await import('../../backend/services/scanManager.js');
  launchBrowser = browserMgr.launchBrowser;
  closeBrowser = browserMgr.closeBrowser;
  resetManagerForTests = scanMgr.resetManagerForTests;

  const app = createApp();
  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', resolve);
  });
  const appAddr = appServer.address();
  appUrl = `http://127.0.0.1:${appAddr.port}`;

  browser = await launchBrowser();
}, 60000);

afterAll(async () => {
  if (typeof closeBrowser === 'function' && browser) {
    await closeBrowser(browser);
  }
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

function attachFixPilotErrorCollectors(page, origin) {
  const pageErrors = [];
  const consoleErrors = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err?.message || String(err));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const locationUrl = msg.location()?.url || '';
      const text = msg.text();
      // Record all FixPilot-origin or script console errors; ignore offline external CDN font/script errors if any
      const isExternalCdn =
        locationUrl.includes('cdn.jsdelivr.net') ||
        locationUrl.includes('fonts.googleapis.com') ||
        locationUrl.includes('fonts.gstatic.com');
      if (!isExternalCdn) {
        consoleErrors.push(`${text}${locationUrl ? ` (${locationUrl})` : ''}`);
      } else if (!locationUrl.startsWith(origin)) {
        // Ignore pure CDN offline errors while keeping FixPilot errors strict
      }
    }
  });

  return { pageErrors, consoleErrors };
}

describe('FixPilot real Chromium E2E', () => {
  it('completes full scan journey: index -> URL submit -> live SSE scan -> dashboard (all 9 defects, no false positives) -> drawer -> JSON export -> history -> repair -> mobile responsive', async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    const { pageErrors, consoleErrors } = attachFixPilotErrorCollectors(page, appUrl);

    try {
      // 1. Landing page (Desktop 1440x900)
      await page.goto(`${appUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('load');

      const title = await page.title();
      expect(title).toContain('FixPilot');
      await page.locator('#analyze-submit-btn').waitFor({ state: 'visible' });
      expect(await page.locator('#try-demo-btn').count()).toBe(0);
      expect(await page.locator('#nav-demo-btn').count()).toBe(0);

      const indexDesktopOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(indexDesktopOverflow).toBe(false);

      await page.screenshot({
        path: path.join(ARTIFACT_DIR, 'e2e-index-desktop-1440x900.png'),
        fullPage: false,
      });

      // Check Mobile 390x844 on index.html
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      const indexMobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(indexMobileOverflow).toBe(false);
      await page.screenshot({
        path: path.join(ARTIFACT_DIR, 'e2e-index-mobile-390x844.png'),
        fullPage: false,
      });

      // Restore Desktop 1440x900, enter authorized target URL, confirm, and submit
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.fill('#url-input', demoUrl);
      await page.check('#auth-checkbox');
      await page.click('#analyze-submit-btn');

      // 2. Live scan page with SSE progress and automatic redirect to dashboard.html
      await page.waitForURL(/\/scan\.html\?scanId=scan_/, { timeout: 15000 });
      const scanUrl = new URL(page.url());
      const scanId = scanUrl.searchParams.get('scanId');
      expect(scanId).toBeTruthy();

      await page.waitForSelector('#stages-checklist li', { timeout: 10000 });
      const stageCount = await page.locator('#stages-checklist li').count();
      expect(stageCount).toBe(15);

      await page.waitForFunction(
        () => {
          const pctEl = document.getElementById('progress-percent');
          const txt = pctEl ? pctEl.textContent : '0%';
          return Number.parseInt(txt, 10) > 0;
        },
        null,
        { timeout: 25000 }
      );

      // Wait for automatic redirect to dashboard.html
      await page.waitForURL(/\/dashboard\.html\?scanId=scan_/, { timeout: 75000 });
      await page.waitForSelector('#issues-table-body tr', { timeout: 20000 });
      await page.waitForTimeout(600);

      // 3. Verify all 9 DemoStore defects are detected without false positives on healthy controls
      const scoreText = (await page.locator('#health-score-number').textContent())?.trim();
      const numericScore = Number(scoreText);
      expect(Number.isFinite(numericScore)).toBe(true);
      expect(numericScore).toBeGreaterThan(0);
      expect(numericScore).toBeLessThan(95);

      const coverageText = (await page.locator('#kpi-coverage').textContent())?.trim();
      expect(coverageText).toBe('100%');

      const sessionToken = await page.evaluate(
        (id) => window.sessionStorage.getItem(`fixpilot_token_${id}`),
        scanId
      );
      expect(sessionToken).toBeTruthy();

      const reportResp = await page.request.get(
        `${appUrl}/api/scans/${encodeURIComponent(scanId)}/report`,
        { headers: { 'X-FixPilot-Token': sessionToken } }
      );
      expect(reportResp.status()).toBe(200);
      const report = await reportResp.json();

      const moduleKeysFound = new Set(report.issues.map((i) => i.moduleKey));
      const allText = report.issues
        .map((i) => `${i.title} ${i.affectedUrl} ${i.affectedElement} ${i.observedBehavior}`)
        .join('\n')
        .toLowerCase();

      expect(moduleKeysFound.has('brokenLinks')).toBe(true);
      expect(allText).toContain('/clearance-vault');

      expect(moduleKeysFound.has('imageIntegrity')).toBe(true);
      expect(allText).toContain('missing-headphones.png');

      expect(moduleKeysFound.has('buttonFunctionality')).toBe(true);
      expect(allText).toContain('login-open-btn');

      expect(moduleKeysFound.has('formFunctionality')).toBe(true);
      expect(allText).toContain('/api/contact');

      expect(moduleKeysFound.has('javascriptStability')).toBe(true);
      expect(allText).toContain('buildcheckouttelemetrypayload');

      expect(moduleKeysFound.has('apiReliability')).toBe(true);
      expect(allText).toContain('/api/products/featured');

      expect(moduleKeysFound.has('mobileResponsiveness')).toBe(true);
      expect(report.responsiveness.viewports.find((v) => v.name === 'mobile')?.overflowDetected).toBe(true);

      expect(moduleKeysFound.has('loadingPerformance')).toBe(true);
      expect(report.performance.metrics.lcpMs).toBeGreaterThan(2000);

      expect(moduleKeysFound.has('layoutStability')).toBe(true);
      expect(report.performance.metrics.cls).toBeGreaterThan(0.1);

      // Verify NO false positives on healthy controls
      for (const issue of report.issues) {
        const ref = `${issue.affectedUrl || ''} ${issue.affectedElement || ''}`.toLowerCase();
        expect(ref).not.toContain('about.html');
        expect(ref).not.toContain('hero-gear.svg');
        expect(ref).not.toContain('novawatch-ultra.svg');
        expect(ref).not.toContain('add-to-cart-btn');
        expect(ref).not.toContain('/api/newsletter');
        expect(ref).not.toContain('/api/health');
      }

      // Desktop dashboard layout & screenshot
      const dashDesktopOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(dashDesktopOverflow).toBe(false);
      await page.screenshot({
        path: path.join(ARTIFACT_DIR, 'e2e-dashboard-desktop-1440x900.png'),
        fullPage: false,
      });

      // 4. Search/filter + Issue Details Drawer (verify real issue rows via .js-view-issue, not empty-state row)
      await page.fill('#issue-search', 'clearance-vault');
      await page.waitForTimeout(150);
      expect(await page.locator('#issues-table-body .js-view-issue').count()).toBeGreaterThanOrEqual(1);

      await page.fill('#issue-search', '');
      await page.selectOption('#filter-severity', 'high');
      await page.waitForTimeout(150);
      expect(await page.locator('#issues-table-body .js-view-issue').count()).toBeGreaterThanOrEqual(1);

      await page.selectOption('#filter-severity', 'all');
      await page.waitForTimeout(150);

      await page.locator('#issues-table-body .js-view-issue').first().click();
      await page.locator('#issue-drawer-backdrop').waitFor({ state: 'visible' });
      const drawerTitle = (await page.locator('#drawer-issue-title').textContent())?.trim() || '';
      expect(drawerTitle.length).toBeGreaterThan(3);
      await page.click('#issue-drawer-close');
      await page.locator('#issue-drawer-backdrop').waitFor({ state: 'hidden' });

      // 5. JSON Export download
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.click('#export-report-btn'),
      ]);
      expect(download.suggestedFilename()).toContain(`fixpilot-report-${scanId}.json`);
      const downloadedPath = await download.path();
      if (downloadedPath) {
        const exportedRaw = await fs.readFile(downloadedPath, 'utf8');
        const exportedJson = JSON.parse(exportedRaw);
        expect(exportedJson.scanId).toBe(scanId);
        expect(exportedJson.issues.length).toBe(report.issues.length);
      }

      // 6. Mobile 390x844 responsive layout & sidebar drawer on dashboard.html
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      const dashMobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(dashMobileOverflow).toBe(false);
      await page.screenshot({
        path: path.join(ARTIFACT_DIR, 'e2e-dashboard-mobile-390x844.png'),
        fullPage: false,
      });

      await page.click('#dash-menu-btn');
      const sidebarClasses = await page.locator('#dash-sidebar').getAttribute('class');
      expect(sidebarClasses).toContain('is-open');
      await page.click('#dash-sidebar-close');

      // 7. Scan History page (history.html)
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${appUrl}/history.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#history-list .history-card', { timeout: 10000 });
      expect(await page.locator('#history-list .history-card').count()).toBeGreaterThanOrEqual(1);

      // 8. Repair Mode page (repair.html)
      await page.goto(`${appUrl}/repair.html`, { waitUntil: 'domcontentloaded' });
      const repairHeading = await page.locator('h1').textContent();
      expect(repairHeading).toContain('Autonomous Code Repair');

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 110000);

  it('supports live Scan Cancellation workflow from scan.html', async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    const { pageErrors, consoleErrors } = attachFixPilotErrorCollectors(page, appUrl);

    try {
      await page.goto(`${appUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.fill('#url-input', demoUrl);
      await page.check('#auth-checkbox');
      await page.click('#analyze-submit-btn');

      await page.waitForURL(/\/scan\.html\?scanId=scan_/, { timeout: 15000 });
      await page.waitForSelector('#cancel-scan-btn', { state: 'visible', timeout: 10000 });
      await page.click('#cancel-scan-btn');

      await page.waitForSelector('#scan-recovery-panel', { state: 'visible', timeout: 20000 });
      const recoveryText = await page.locator('#scan-recovery-panel').textContent();
      expect(recoveryText).toContain('Scan Cancelled');
      const badgeText = await page.locator('#scan-status-badge').textContent();
      expect(badgeText).toContain('CANCELLED');

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 45000);
});
