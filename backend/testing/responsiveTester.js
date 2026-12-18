import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS, VIEWPORTS } from '../utils/constants.js';
import {
  BROWSER_SELECTOR_FN,
  captureEvidenceScreenshot,
  createIssue,
  createModuleResult,
  throwIfAborted,
} from '../services/browserManager.js';

export async function runResponsiveTester(page, options = {}) {
  const {
    targetUrl = page?.url() || '',
    scanId = 'scan',
    captureScreenshot = null,
    screenshotsDir = null,
    signal = null,
  } = options;

  throwIfAborted(signal);

  if (!page) {
    return createModuleResult({
      moduleKey: MODULE_KEYS.RESPONSIVE,
      status: 'unavailable',
      measurable: false,
      summary: 'Page instance unavailable for responsive layout testing.',
    });
  }

  const originalViewport = page.viewportSize() || { width: 1440, height: 900 };
  const issues = [];
  const screenshots = [];
  const viewportResults = [];

  let passedChecks = 0;
  let failedChecks = 0;
  let needsReviewChecks = 0;

  let hasViewportMeta = false;
  let viewportMetaContent = '';

  try {
    const metaInfo = await page.evaluate(() => {
      const meta = document.querySelector('meta[name="viewport" i]');
      return {
        exists: Boolean(meta),
        content: meta ? (meta.getAttribute('content') || '').trim() : '',
      };
    });

    hasViewportMeta = metaInfo.exists;
    viewportMetaContent = metaInfo.content;

    if (!hasViewportMeta) {
      failedChecks += 1;
      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.RESPONSIVE,
          title: 'Missing <meta name="viewport"> tag',
          severity: SEVERITY.MEDIUM,
          verificationStatus: VERIFICATION_STATUS.CONFIRMED,
          affectedUrl: targetUrl,
          affectedElement: 'head > meta[name="viewport"]',
          expectedBehavior: 'Document <head> should define a responsive <meta name="viewport"> tag.',
          observedBehavior: 'No <meta name="viewport"> tag was found in the document head.',
          evidence: { hasViewportMeta: false },
          dedupeKey: `${MODULE_KEYS.RESPONSIVE}::missing_viewport_meta`,
        })
      );
    } else {
      passedChecks += 1;
    }

    for (const vp of VIEWPORTS) {
      throwIfAborted(signal);

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
      await page.waitForTimeout(250).catch(() => {});
      throwIfAborted(signal);

      const layoutAudit = await page.evaluate(
        `(function() {
          ${BROWSER_SELECTOR_FN}
          const innerWidth = window.innerWidth;
          const scrollWidth = Math.max(
            document.documentElement ? document.documentElement.scrollWidth : 0,
            document.body ? document.body.scrollWidth : 0
          );
          const overflowDetected = scrollWidth > innerWidth + 1;

          const overflowingElements = [];
          const clippedElements = [];
          const smallTargets = [];
          const smallText = [];
          const overlappingSiblings = [];

          const allElements = Array.from(document.body ? document.body.querySelectorAll('*') : []);
          const maxScan = Math.min(allElements.length, 400);

          for (let i = 0; i < maxScan; i += 1) {
            const el = allElements[i];
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
              continue;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;

            // Horizontal overflow offender
            if (overflowDetected && rect.right > innerWidth + 2 && el.tagName !== 'HTML' && el.tagName !== 'BODY') {
              overflowingElements.push({
                selector: __fixpilotGetSelector(el),
                right: Math.round(rect.right),
                width: Math.round(rect.width),
                innerWidth,
              });
            }

            // Clipped element check (horizontal text clipping without scroll)
            if (
              (style.overflowX === 'hidden' || style.overflowX === 'clip') &&
              el.clientWidth > 20 &&
              el.scrollWidth > el.clientWidth + 8 &&
              el.children.length === 0 &&
              (el.innerText || '').trim().length > 0
            ) {
              clippedElements.push({
                selector: __fixpilotGetSelector(el),
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
              });
            }

            // Interactive target size check (< 44x44) on touch viewports
            const isInteractive =
              el.matches('a[href], button, [role="button"], input:not([type="hidden"]), select, textarea');
            if (isInteractive && (rect.width < 44 || rect.height < 44)) {
              smallTargets.push({
                selector: __fixpilotGetSelector(el),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              });
            }

            // Small text (< 12px) on leaf text containers
            const hasDirectText = Array.from(el.childNodes).some(
              (n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0
            );
            if (hasDirectText) {
              const fontSize = parseFloat(style.fontSize || '16');
              if (Number.isFinite(fontSize) && fontSize > 0 && fontSize < 12) {
                smallText.push({
                  selector: __fixpilotGetSelector(el),
                  fontSize: Number(fontSize.toFixed(1)),
                });
              }
            }
          }

          // Heuristic sibling overlap check on direct children of layout containers
          const containers = Array.from(document.querySelectorAll('main, section, header, nav, footer, form'));
          for (const container of containers.slice(0, 20)) {
            const children = Array.from(container.children).filter((c) => {
              const st = window.getComputedStyle(c);
              if (st.display === 'none' || st.visibility === 'hidden' || st.position === 'fixed' || st.position === 'sticky') {
                return false;
              }
              const r = c.getBoundingClientRect();
              return r.width > 4 && r.height > 4;
            });
            for (let a = 0; a < children.length && overlappingSiblings.length < 10; a += 1) {
              const ra = children[a].getBoundingClientRect();
              for (let b = a + 1; b < children.length; b += 1) {
                const rb = children[b].getBoundingClientRect();
                const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
                const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
                if (overlapX > 6 && overlapY > 6) {
                  overlappingSiblings.push({
                    first: __fixpilotGetSelector(children[a]),
                    second: __fixpilotGetSelector(children[b]),
                    overlapX: Math.round(overlapX),
                    overlapY: Math.round(overlapY),
                  });
                  break;
                }
              }
            }
          }

          return {
            innerWidth,
            scrollWidth,
            overflowDetected,
            overflowingElements: overflowingElements.slice(0, 10),
            clippedElements: clippedElements.slice(0, 10),
            smallTargets: smallTargets.slice(0, 10),
            smallText: smallText.slice(0, 10),
            overlappingSiblings: overlappingSiblings.slice(0, 10),
          };
        })();`
      );

      const shot = await captureEvidenceScreenshot({
        page,
        scanId,
        label: `responsive_${vp.name}`,
        viewport: vp.name,
        fullPage: false,
        captureScreenshot,
        screenshotsDir,
      });
      if (shot) screenshots.push(shot);

      viewportResults.push({
        name: vp.name,
        label: vp.label,
        width: vp.width,
        height: vp.height,
        overflowDetected: layoutAudit.overflowDetected,
        hasHorizontalOverflow: layoutAudit.overflowDetected,
        scrollWidth: layoutAudit.scrollWidth,
        innerWidth: layoutAudit.innerWidth,
        clippedElementsCount: layoutAudit.clippedElements.length,
        overlappingSiblingsCount: layoutAudit.overlappingSiblings.length,
        smallTargetsCount: layoutAudit.smallTargets.length,
        smallTextCount: layoutAudit.smallText.length,
        screenshotFilename: shot?.filename || null,
      });

      if (layoutAudit.overflowDetected) {
        failedChecks += 1;
        const primaryOffender = layoutAudit.overflowingElements[0]?.selector || 'document.documentElement';
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.RESPONSIVE,
            title: `Horizontal overflow detected on ${vp.label} (${vp.width}x${vp.height})`,
            severity: vp.name === 'mobile' ? SEVERITY.MEDIUM : SEVERITY.LOW,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: targetUrl,
            affectedElement: primaryOffender,
            expectedBehavior: `Page content should fit within ${vp.width}px viewport width without horizontal scrolling.`,
            observedBehavior: `scrollWidth (${layoutAudit.scrollWidth}px) exceeds innerWidth (${layoutAudit.innerWidth}px) at ${vp.width}x${vp.height}.`,
            evidence: {
              viewport: vp.name,
              width: vp.width,
              height: vp.height,
              scrollWidth: layoutAudit.scrollWidth,
              innerWidth: layoutAudit.innerWidth,
              overflowingElements: layoutAudit.overflowingElements,
            },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.RESPONSIVE}::overflow::${vp.name}`,
          })
        );
      } else {
        passedChecks += 1;
      }

      if (layoutAudit.clippedElements.length > 0) {
        failedChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.RESPONSIVE,
            title: `Clipped content detected on ${vp.label} (${vp.width}x${vp.height})`,
            severity: SEVERITY.LOW,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: targetUrl,
            affectedElement: layoutAudit.clippedElements[0].selector,
            expectedBehavior: 'Text and content blocks should wrap or adapt cleanly without clipping.',
            observedBehavior: `${layoutAudit.clippedElements.length} element(s) clip horizontal content at ${vp.width}x${vp.height}.`,
            evidence: { viewport: vp.name, clippedElements: layoutAudit.clippedElements },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.RESPONSIVE}::clipped::${vp.name}`,
          })
        );
      }

      if (layoutAudit.overlappingSiblings.length > 0) {
        needsReviewChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.RESPONSIVE,
            title: `Potential overlapping elements on ${vp.label} (${vp.width}x${vp.height})`,
            severity: SEVERITY.LOW,
            verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: targetUrl,
            affectedElement: layoutAudit.overlappingSiblings[0].first,
            expectedBehavior: 'Sibling layout elements should maintain clear separation across breakpoints.',
            observedBehavior: `Detected ${layoutAudit.overlappingSiblings.length} sibling bounding-box overlap(s) at ${vp.width}x${vp.height}.`,
            evidence: { viewport: vp.name, overlappingSiblings: layoutAudit.overlappingSiblings },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.RESPONSIVE}::overlap::${vp.name}`,
          })
        );
      }

      if (vp.hasTouch && layoutAudit.smallTargets.length > 0) {
        needsReviewChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.RESPONSIVE,
            title: `Small touch targets (< 44x44px) on ${vp.label}`,
            severity: SEVERITY.LOW,
            verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: targetUrl,
            affectedElement: layoutAudit.smallTargets[0].selector,
            expectedBehavior: 'Touch interactive targets should measure at least 44x44px.',
            observedBehavior: `Found ${layoutAudit.smallTargets.length} interactive control(s) smaller than 44x44px on ${vp.label}.`,
            evidence: { viewport: vp.name, smallTargets: layoutAudit.smallTargets },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.RESPONSIVE}::small_targets::${vp.name}`,
          })
        );
      }

      if (layoutAudit.smallText.length > 0) {
        needsReviewChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.RESPONSIVE,
            title: `Small text (< 12px) detected on ${vp.label}`,
            severity: SEVERITY.LOW,
            verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: targetUrl,
            affectedElement: layoutAudit.smallText[0].selector,
            expectedBehavior: 'Body and UI text should remain >= 12px for readability.',
            observedBehavior: `Found ${layoutAudit.smallText.length} text element(s) below 12px on ${vp.label}.`,
            evidence: { viewport: vp.name, smallText: layoutAudit.smallText },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.RESPONSIVE}::small_text::${vp.name}`,
          })
        );
      }
    }
  } finally {
    await page.setViewportSize(originalViewport).catch(() => {});
  }

  const totalChecks = passedChecks + failedChecks + needsReviewChecks;

  return createModuleResult({
    moduleKey: MODULE_KEYS.RESPONSIVE,
    status: failedChecks > 0 || needsReviewChecks > 0 ? 'issues_found' : 'passed',
    measurable: true,
    totalChecks,
    passedChecks,
    failedChecks,
    needsReviewChecks,
    skippedChecks: 0,
    summary: `Tested ${VIEWPORTS.length} viewports (Mobile, Tablet, Desktop): ${passedChecks} passed, ${failedChecks} failed, ${needsReviewChecks} need review.`,
    metrics: {
      hasViewportMeta,
      viewportMetaContent,
      viewports: viewportResults,
    },
    issues,
    screenshots,
  });
}
