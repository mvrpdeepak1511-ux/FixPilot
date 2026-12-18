import { LIMITS } from '../config/limits.js';
import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import { truncateString } from '../utils/helpers.js';
import {
  BROWSER_SELECTOR_FN,
  captureEvidenceScreenshot,
  createIssue,
  createModuleResult,
  throwIfAborted,
} from '../services/browserManager.js';

const DESTRUCTIVE_KEYWORDS = [
  'delete account',
  'delete my account',
  'destroy',
  'wipe',
  'erase',
  'drop database',
  'pay real money',
  'charge card',
  'terminate account',
  'remove account',
];

function isDestructiveButton(btn) {
  const combined = `${btn.text} ${btn.ariaLabel} ${btn.id} ${btn.name}`.toLowerCase();
  return DESTRUCTIVE_KEYWORDS.some((kw) => combined.includes(kw));
}

export async function runButtonTester(page, options = {}) {
  const {
    targetUrl = page?.url() || '',
    isPassiveExternal = true,
    javascriptMonitor = null,
    networkMonitor = null,
    testConfig = null,
    scanId = 'scan',
    captureScreenshot = null,
    screenshotsDir = null,
    signal = null,
    maxButtons = LIMITS.MAX_BUTTON_INTERACTIONS,
    interactionTimeoutMs = LIMITS.INTERACTION_TIMEOUT_MS,
  } = options;

  throwIfAborted(signal);

  if (!page) {
    return createModuleResult({
      moduleKey: MODULE_KEYS.BUTTONS,
      status: 'unavailable',
      measurable: false,
      summary: 'Page instance unavailable for button testing.',
    });
  }

  const initialUrl = page.url() || targetUrl;

  const discoveredButtons = await page.evaluate(
    `(function() {
      ${BROWSER_SELECTOR_FN}
      const nodes = Array.from(
        document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]')
      );
      const results = [];
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const isVisible =
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          parseFloat(style.opacity || '1') > 0;
        if (!isVisible) continue;

        const ariaLabel = (el.getAttribute('aria-label') || '').trim();
        const title = (el.getAttribute('title') || '').trim();
        const value = (el.value || '').trim();
        const text = (el.innerText || el.textContent || '').trim();
        const accessibleName = ariaLabel || text || value || title;

        const disabled =
          Boolean(el.disabled) ||
          el.getAttribute('aria-disabled') === 'true';

        // Check obstruction using elementFromPoint at center if in viewport
        let obstructed = false;
        let obstructingSelector = '';
        if (
          rect.top >= 0 &&
          rect.left >= 0 &&
          rect.bottom <= window.innerHeight &&
          rect.right <= window.innerWidth
        ) {
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const topEl = document.elementFromPoint(cx, cy);
          if (topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el)) {
            obstructed = true;
            obstructingSelector = __fixpilotGetSelector(topEl);
          }
        }

        results.push({
          selector: __fixpilotGetSelector(el),
          tag: el.tagName.toLowerCase(),
          type: (el.getAttribute('type') || '').toLowerCase(),
          id: el.id || '',
          name: el.getAttribute('name') || '',
          text: text.slice(0, 120),
          ariaLabel: ariaLabel.slice(0, 120),
          accessibleName: accessibleName.slice(0, 120),
          disabled,
          obstructed,
          obstructingSelector,
          insideForm: Boolean(el.closest('form')),
        });
      }
      return results;
    })();`
  );

  throwIfAborted(signal);

  const buttons = discoveredButtons.slice(0, maxButtons);
  const issues = [];
  const screenshots = [];
  const interactionLogs = [];

  let passedChecks = 0;
  let failedChecks = 0;
  let needsReviewChecks = 0;
  let skippedChecks = 0;

  const expectedButtonsMap = new Map();
  if (testConfig && Array.isArray(testConfig.buttons)) {
    for (const cfg of testConfig.buttons) {
      if (cfg.selector) expectedButtonsMap.set(cfg.selector, cfg);
    }
  }

  for (let i = 0; i < buttons.length; i += 1) {
    throwIfAborted(signal);
    const btn = buttons[i];
    const label = btn.accessibleName || btn.selector;

    if (!btn.accessibleName) {
      needsReviewChecks += 1;
      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.BUTTONS,
          title: 'Interactive button missing accessible name',
          severity: SEVERITY.MEDIUM,
          verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
          affectedUrl: page.url() || targetUrl,
          affectedElement: btn.selector,
          expectedBehavior: 'Visible buttons should have discernible text or aria-label.',
          observedBehavior: `Button ${btn.selector} has no visible text, value, title, or aria-label.`,
          evidence: { selector: btn.selector, tag: btn.tag },
          dedupeKey: `${MODULE_KEYS.BUTTONS}::missing_name::${btn.selector}`,
        })
      );
    }

    if (btn.disabled) {
      skippedChecks += 1;
      interactionLogs.push({ selector: btn.selector, label, outcome: 'disabled_skipped' });
      continue;
    }

    if (btn.obstructed) {
      failedChecks += 1;
      const shot = await captureEvidenceScreenshot({
        page,
        scanId,
        label: `button_obstructed_${i}`,
        viewport: 'desktop',
        captureScreenshot,
        screenshotsDir,
      });
      if (shot) screenshots.push(shot);

      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.BUTTONS,
          title: `Button "${truncateString(label, 50)}" is obstructed`,
          severity: SEVERITY.HIGH,
          verificationStatus: VERIFICATION_STATUS.CONFIRMED,
          affectedUrl: page.url() || targetUrl,
          affectedElement: btn.selector,
          expectedBehavior: 'Interactive button should be clickable without being covered by another element.',
          observedBehavior: `Element ${btn.obstructingSelector || 'overlay'} intercepts pointer events over ${btn.selector}.`,
          evidence: { selector: btn.selector, obstructingSelector: btn.obstructingSelector },
          screenshotFilename: shot?.filename || null,
          dedupeKey: `${MODULE_KEYS.BUTTONS}::obstructed::${btn.selector}`,
        })
      );
      interactionLogs.push({ selector: btn.selector, label, outcome: 'obstructed' });
      continue;
    }

    if (isPassiveExternal) {
      passedChecks += 1;
      interactionLogs.push({ selector: btn.selector, label, outcome: 'passive_inspected' });
      continue;
    }

    if (isDestructiveButton(btn)) {
      skippedChecks += 1;
      interactionLogs.push({ selector: btn.selector, label, outcome: 'destructive_skipped' });
      continue;
    }

    // Submit buttons inside forms are tested cleanly by formTester to avoid duplicate side effects
    if (btn.insideForm && btn.type === 'submit') {
      skippedChecks += 1;
      interactionLogs.push({ selector: btn.selector, label, outcome: 'deferred_to_form_tester' });
      continue;
    }

    // Authorized interactive mode: click and observe
    const interactionLabel = `button: ${truncateString(label, 60)}`;
    const jsStartIdx = javascriptMonitor ? javascriptMonitor.getEventCount() : 0;
    const netStartIdx = networkMonitor ? networkMonitor.getAllRecords().length : 0;

    if (javascriptMonitor) javascriptMonitor.setInteraction(interactionLabel);
    if (networkMonitor) networkMonitor.setInteraction(interactionLabel);

    let domBefore = '';
    try {
      domBefore = await page.evaluate(() => ({
        bodyLen: document.body ? document.body.innerHTML.length : 0,
        bodyText: document.body ? document.body.innerText.slice(0, 1500) : '',
        url: window.location.href,
      }));

      const locator = page.locator(btn.selector).first();
      await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      await locator.click({ timeout: interactionTimeoutMs });
      await page.waitForTimeout(350);

      const domAfter = await page.evaluate(() => ({
        bodyLen: document.body ? document.body.innerHTML.length : 0,
        bodyText: document.body ? document.body.innerText.slice(0, 1500) : '',
        url: window.location.href,
        visibleErrors: Array.from(
          document.querySelectorAll('[role="alert"], .error, .alert-error, .error-message, [data-error="true"]')
        )
          .filter((el) => {
            const st = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0;
          })
          .map((el) => (el.innerText || el.textContent || '').trim())
          .filter(Boolean),
      }));

      const newJsErrors = javascriptMonitor
        ? javascriptMonitor
            .getEventsSince(jsStartIdx)
            .filter((e) => e.level === 'error' && !e.message.startsWith('Failed to load resource:'))
        : [];
      const newNetFailures = networkMonitor
        ? networkMonitor
            .getAllRecords()
            .slice(netStartIdx)
            .filter((r) => !r.ok && !r.blockedByPolicy && !r.abortedByNavigation)
        : [];

      const domChanged =
        domAfter.url !== domBefore.url ||
        Math.abs(domAfter.bodyLen - domBefore.bodyLen) > 0 ||
        domAfter.bodyText !== domBefore.bodyText;

      const cfgExpectation = expectedButtonsMap.get(btn.selector);

      if (newJsErrors.length > 0) {
        failedChecks += 1;
        const shot = await captureEvidenceScreenshot({
          page,
          scanId,
          label: `button_jserror_${i}`,
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (shot) screenshots.push(shot);

        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.BUTTONS,
            title: `Button "${truncateString(label, 50)}" triggered JavaScript error`,
            severity: SEVERITY.HIGH,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: domAfter.url || targetUrl,
            affectedElement: btn.selector,
            expectedBehavior: `Clicking "${label}" should execute cleanly without runtime exceptions.`,
            observedBehavior: `Clicking ${btn.selector} triggered: ${newJsErrors[0].message}`,
            evidence: {
              selector: btn.selector,
              label,
              errorMessage: newJsErrors[0].message,
              stack: newJsErrors[0].stack,
            },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.BUTTONS}::js_error::${btn.selector}`,
          })
        );
        interactionLogs.push({ selector: btn.selector, label, outcome: 'js_error' });
      } else if (newNetFailures.length > 0) {
        failedChecks += 1;
        const shot = await captureEvidenceScreenshot({
          page,
          scanId,
          label: `button_netfail_${i}`,
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (shot) screenshots.push(shot);

        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.BUTTONS,
            title: `Button "${truncateString(label, 50)}" triggered failed request (${newNetFailures[0].status})`,
            severity: SEVERITY.HIGH,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: newNetFailures[0].url,
            affectedElement: btn.selector,
            expectedBehavior: `Action triggered by "${label}" should succeed.`,
            observedBehavior: `Clicking ${btn.selector} caused ${newNetFailures[0].method} ${newNetFailures[0].url} to fail with status ${newNetFailures[0].status}.`,
            evidence: {
              selector: btn.selector,
              request: newNetFailures[0],
            },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.BUTTONS}::net_fail::${btn.selector}`,
          })
        );
        interactionLogs.push({ selector: btn.selector, label, outcome: 'network_failure' });
      } else if (domAfter.visibleErrors.length > 0) {
        failedChecks += 1;
        const shot = await captureEvidenceScreenshot({
          page,
          scanId,
          label: `button_ui_error_${i}`,
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (shot) screenshots.push(shot);

        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.BUTTONS,
            title: `Button "${truncateString(label, 50)}" displayed an error state`,
            severity: SEVERITY.HIGH,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: domAfter.url || targetUrl,
            affectedElement: btn.selector,
            expectedBehavior: `Clicking "${label}" should complete its intended UI action without error.`,
            observedBehavior: `Visible error shown after clicking ${btn.selector}: "${truncateString(domAfter.visibleErrors[0], 180)}".`,
            evidence: {
              selector: btn.selector,
              visibleErrors: domAfter.visibleErrors,
            },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.BUTTONS}::ui_error::${btn.selector}`,
          })
        );
        interactionLogs.push({ selector: btn.selector, label, outcome: 'visible_error' });
      } else if (!domChanged && newNetFailures.length === 0) {
        const isConfirmedNoOp = Boolean(cfgExpectation?.expectedChange);
        if (isConfirmedNoOp) {
          failedChecks += 1;
        } else {
          needsReviewChecks += 1;
        }

        const shot = await captureEvidenceScreenshot({
          page,
          scanId,
          label: `button_noop_${i}`,
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (shot) screenshots.push(shot);

        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.BUTTONS,
            title: `Button "${truncateString(label, 50)}" produced no observable UI or navigation effect`,
            severity: isConfirmedNoOp ? SEVERITY.HIGH : SEVERITY.MEDIUM,
            verificationStatus: isConfirmedNoOp
              ? VERIFICATION_STATUS.CONFIRMED
              : VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: domAfter.url || targetUrl,
            affectedElement: btn.selector,
            expectedBehavior: cfgExpectation?.expectedBehavior || `Clicking "${label}" should trigger a visible UI state change, modal, or navigation.`,
            observedBehavior: `Clicking ${btn.selector} resulted in no measurable DOM mutation, URL change, or network response.`,
            evidence: { selector: btn.selector, label },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.BUTTONS}::no_effect::${btn.selector}`,
          })
        );
        interactionLogs.push({ selector: btn.selector, label, outcome: 'no_observable_effect' });
      } else {
        passedChecks += 1;
        interactionLogs.push({ selector: btn.selector, label, outcome: 'passed' });
      }

      // Restore initial page URL if click navigated away
      if (domAfter.url !== initialUrl) {
        await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: LIMITS.NAVIGATION_TIMEOUT_MS }).catch(() => {});
      }
    } catch (err) {
      throwIfAborted(signal);
      needsReviewChecks += 1;
      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.BUTTONS,
          title: `Button "${truncateString(label, 50)}" could not be cleanly interacted with`,
          severity: SEVERITY.LOW,
          verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
          affectedUrl: page.url() || targetUrl,
          affectedElement: btn.selector,
          expectedBehavior: `Button "${label}" should be reliably clickable.`,
          observedBehavior: `Interaction check raised: ${truncateString(err?.message || 'Click error', 200)}`,
          evidence: { selector: btn.selector, error: err?.message },
          dedupeKey: `${MODULE_KEYS.BUTTONS}::click_exception::${btn.selector}`,
        })
      );
      interactionLogs.push({ selector: btn.selector, label, outcome: 'click_exception' });
    } finally {
      if (javascriptMonitor) javascriptMonitor.clearInteraction();
      if (networkMonitor) networkMonitor.clearInteraction();
    }
  }

  const totalConclusiveAndReview = passedChecks + failedChecks + needsReviewChecks;
  const measurable = totalConclusiveAndReview > 0;

  return createModuleResult({
    moduleKey: MODULE_KEYS.BUTTONS,
    status: !measurable ? 'skipped' : failedChecks > 0 || needsReviewChecks > 0 ? 'issues_found' : 'passed',
    measurable,
    totalChecks: totalConclusiveAndReview + skippedChecks,
    passedChecks,
    failedChecks,
    needsReviewChecks,
    skippedChecks,
    summary: measurable
      ? `Evaluated ${buttons.length} visible button(s) (${isPassiveExternal ? 'passive inspection' : 'interactive mode'}): ${passedChecks} passed, ${failedChecks} failed, ${needsReviewChecks} need review.`
      : 'No testable buttons discovered on the page.',
    metrics: {
      mode: isPassiveExternal ? 'passive_external' : 'interactive',
      discoveredButtonsCount: discoveredButtons.length,
      testedButtonsCount: buttons.length,
      passedButtonsCount: passedChecks,
      failedButtonsCount: failedChecks,
      needsReviewButtonsCount: needsReviewChecks,
      skippedButtonsCount: skippedChecks,
      interactions: interactionLogs,
    },
    issues,
    screenshots,
  });
}
