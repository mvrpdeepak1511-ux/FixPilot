import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import { truncateString } from '../utils/helpers.js';
import {
  BROWSER_SELECTOR_FN,
  captureEvidenceScreenshot,
  createIssue,
  createModuleResult,
  sanitizeUrlForEvidence,
  throwIfAborted,
} from '../services/browserManager.js';

export async function runImageChecker(page, options = {}) {
  const {
    targetUrl = page?.url() || '',
    networkMonitor = null,
    scanId = 'scan',
    captureScreenshot = null,
    screenshotsDir = null,
    signal = null,
  } = options;

  throwIfAborted(signal);

  if (!page) {
    return createModuleResult({
      moduleKey: MODULE_KEYS.IMAGES,
      status: 'unavailable',
      measurable: false,
      summary: 'Page instance unavailable for image checking.',
    });
  }

  // Progressively scroll to trigger lazy-loaded images (loading="lazy")
  await page.evaluate(async () => {
    const height = Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
    const steps = [0, 0.35, 0.7, 1.0, 0];
    for (const frac of steps) {
      window.scrollTo(0, Math.round(height * frac));
      await new Promise((r) => setTimeout(r, 150));
    }
  });
  await page.waitForTimeout(300).catch(() => {});
  throwIfAborted(signal);

  const domImages = await page.evaluate(
    `(function() {
      ${BROWSER_SELECTOR_FN}
      return Array.from(document.querySelectorAll('img')).map((img) => {
        const rect = img.getBoundingClientRect();
        const style = window.getComputedStyle(img);
        const visible = style.display !== 'none' && style.visibility !== 'hidden';
        const rawSrc = img.getAttribute('src') || '';
        return {
          selector: __fixpilotGetSelector(img),
          rawSrc,
          currentSrc: img.currentSrc || img.src || '',
          alt: (img.getAttribute('alt') || '').trim().slice(0, 100),
          complete: Boolean(img.complete),
          naturalWidth: Number(img.naturalWidth || 0),
          naturalHeight: Number(img.naturalHeight || 0),
          visible,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          loading: img.getAttribute('loading') || 'eager',
        };
      });
    })();`
  );

  throwIfAborted(signal);

  const failedNetworkImages = networkMonitor ? networkMonitor.getFailedImages() : [];
  const failedByUrl = new Map();
  for (const rec of failedNetworkImages) {
    failedByUrl.set(rec.url, rec);
  }

  const issues = [];
  const screenshots = [];
  const seenBrokenKeys = new Set();

  let passedChecks = 0;
  let failedChecks = 0;
  let needsReviewChecks = 0;
  let brokenViewportShot = null;

  for (let i = 0; i < domImages.length; i += 1) {
    throwIfAborted(signal);
    const img = domImages[i];
    const safeSrc = sanitizeUrlForEvidence(img.currentSrc || img.rawSrc);
    const netMatch = failedByUrl.get(safeSrc);

    const isMissingSrc = !img.rawSrc && !img.currentSrc;
    const isBroken = isMissingSrc || !img.complete || img.naturalWidth === 0 || Boolean(netMatch);

    if (!isBroken) {
      passedChecks += 1;
      continue;
    }

    const dedupeKey = `${MODULE_KEYS.IMAGES}::${safeSrc || img.selector}`;
    if (seenBrokenKeys.has(dedupeKey)) continue;
    seenBrokenKeys.add(dedupeKey);

    failedChecks += 1;

    let shot = null;
    if (img.visible) {
      shot = await captureEvidenceScreenshot({
        page,
        locator: page.locator(img.selector).first(),
        scanId,
        label: `broken_image_${i}`,
        viewport: 'desktop',
        captureScreenshot,
        screenshotsDir,
      });
      if (shot) {
        screenshots.push(shot);
      } else if (!brokenViewportShot) {
        brokenViewportShot = await captureEvidenceScreenshot({
          page,
          scanId,
          label: 'broken_images_page',
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (brokenViewportShot) screenshots.push(brokenViewportShot);
        shot = brokenViewportShot;
      }
    }

    const statusReason = netMatch
      ? `HTTP ${netMatch.status || netMatch.statusText}`
      : isMissingSrc
      ? 'missing src attribute'
      : 'naturalWidth === 0 (image failed to decode or load)';

    issues.push(
      createIssue({
        moduleKey: MODULE_KEYS.IMAGES,
        title: `Broken image asset (${truncateString(img.rawSrc || img.selector, 60)})`,
        severity: SEVERITY.HIGH,
        verificationStatus: VERIFICATION_STATUS.CONFIRMED,
        affectedUrl: safeSrc || targetUrl,
        affectedElement: img.selector,
        expectedBehavior: 'Image element should load successfully with naturalWidth > 0.',
        observedBehavior: `Image "${img.alt || img.rawSrc || img.selector}" failed to load (${statusReason}).`,
        evidence: {
          selector: img.selector,
          src: safeSrc,
          rawSrc: img.rawSrc,
          alt: img.alt,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          networkStatus: netMatch?.status ?? null,
        },
        screenshotFilename: shot?.filename || null,
        dedupeKey,
      })
    );
  }

  // Catch any failed image network requests whose DOM node wasn't matched
  for (const netImg of failedNetworkImages) {
    const key = `${MODULE_KEYS.IMAGES}::${netImg.url}`;
    if (seenBrokenKeys.has(key)) continue;
    seenBrokenKeys.add(key);
    failedChecks += 1;

    issues.push(
      createIssue({
        moduleKey: MODULE_KEYS.IMAGES,
        title: `Image network request failed (${netImg.status || netImg.statusText})`,
        severity: SEVERITY.MEDIUM,
        verificationStatus: VERIFICATION_STATUS.CONFIRMED,
        affectedUrl: netImg.url,
        affectedElement: `img[src*="${truncateString(netImg.url, 60)}"]`,
        expectedBehavior: 'Image resource should return HTTP 2xx.',
        observedBehavior: `Image request ${netImg.url} failed with ${netImg.status || netImg.statusText}.`,
        evidence: { url: netImg.url, status: netImg.status, statusText: netImg.statusText },
        dedupeKey: key,
      })
    );
  }

  const totalChecks = passedChecks + failedChecks + needsReviewChecks;
  const measurable = totalChecks > 0;

  return createModuleResult({
    moduleKey: MODULE_KEYS.IMAGES,
    status: !measurable ? 'skipped' : failedChecks > 0 ? 'issues_found' : 'passed',
    measurable,
    totalChecks,
    passedChecks,
    failedChecks,
    needsReviewChecks,
    skippedChecks: 0,
    summary: measurable
      ? `Checked ${totalChecks} image(s): ${passedChecks} loaded cleanly, ${failedChecks} broken.`
      : 'No <img> elements or image requests found on the page.',
    metrics: {
      totalImages: domImages.length,
      healthyImagesCount: passedChecks,
      brokenImagesCount: failedChecks,
      lazyImagesCount: domImages.filter((i) => i.loading === 'lazy').length,
      failedNetworkImagesCount: failedNetworkImages.length,
    },
    issues,
    screenshots,
  });
}
