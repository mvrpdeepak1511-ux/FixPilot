import { LIMITS } from '../config/limits.js';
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

const DESTRUCTIVE_FORM_KEYWORDS = [
  'delete-account',
  'remove-account',
  'destroy',
  'payment',
  'credit-card',
  'cc-number',
  'cvv',
  'billing-charge',
];

function isDestructiveForm(form) {
  const combined = `${form.id} ${form.action} ${form.fields.map((f) => `${f.name} ${f.id} ${f.autocomplete}`).join(' ')}`.toLowerCase();
  return DESTRUCTIVE_FORM_KEYWORDS.some((kw) => combined.includes(kw));
}

function syntheticValueForField(field) {
  const type = (field.type || 'text').toLowerCase();
  const hint = `${field.name} ${field.id} ${field.placeholder} ${field.labelText}`.toLowerCase();

  if (type === 'email' || hint.includes('email')) return 'test.user@example.com';
  if (type === 'password' || hint.includes('password')) return 'TestPass!123';
  if (type === 'tel' || hint.includes('phone')) return '555-0100';
  if (type === 'url') return 'https://example.com';
  if (type === 'number') return '1';
  if (hint.includes('name')) return 'Alex Tester';
  if (hint.includes('subject')) return 'Diagnostic Verification';
  if (field.tag === 'textarea' || hint.includes('message') || hint.includes('comment')) {
    return 'Automated FixPilot diagnostic test message.';
  }
  return 'FixPilot Test';
}

export async function runFormTester(page, options = {}) {
  const {
    targetUrl = page?.url() || '',
    isPassiveExternal = true,
    javascriptMonitor = null,
    networkMonitor = null,
    scanId = 'scan',
    captureScreenshot = null,
    screenshotsDir = null,
    signal = null,
    interactionTimeoutMs = LIMITS.INTERACTION_TIMEOUT_MS,
  } = options;

  throwIfAborted(signal);

  if (!page) {
    return createModuleResult({
      moduleKey: MODULE_KEYS.FORMS,
      status: 'unavailable',
      measurable: false,
      summary: 'Page instance unavailable for form testing.',
    });
  }

  const initialUrl = page.url() || targetUrl;

  const forms = await page.evaluate(
    `(function() {
      ${BROWSER_SELECTOR_FN}
      return Array.from(document.querySelectorAll('form')).map((form) => {
        const fields = Array.from(form.querySelectorAll('input, textarea, select')).map((el) => {
          const type = (el.getAttribute('type') || '').toLowerCase();
          const id = el.id || '';
          const ariaLabel = (el.getAttribute('aria-label') || '').trim();
          const placeholder = (el.getAttribute('placeholder') || '').trim();
          let labelText = '';
          if (id) {
            const lbl = form.querySelector('label[for="' + CSS.escape(id) + '"]') || document.querySelector('label[for="' + CSS.escape(id) + '"]');
            if (lbl) labelText = (lbl.innerText || lbl.textContent || '').trim();
          }
          if (!labelText) {
            const parentLbl = el.closest('label');
            if (parentLbl) labelText = (parentLbl.innerText || parentLbl.textContent || '').trim();
          }
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const visible = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
          return {
            selector: __fixpilotGetSelector(el),
            tag: el.tagName.toLowerCase(),
            type,
            id,
            name: el.getAttribute('name') || '',
            autocomplete: el.getAttribute('autocomplete') || '',
            required: Boolean(el.required || el.getAttribute('aria-required') === 'true'),
            hasAccessibleLabel: Boolean(labelText || ariaLabel || el.getAttribute('aria-labelledby')),
            labelText: labelText.slice(0, 80),
            placeholder: placeholder.slice(0, 80),
            visible,
            disabled: Boolean(el.disabled),
          };
        });

        const submitEl = form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
        const formRect = form.getBoundingClientRect();
        const formStyle = window.getComputedStyle(form);
        const formVisible =
          formRect.width > 0 &&
          formRect.height > 0 &&
          formStyle.display !== 'none' &&
          formStyle.visibility !== 'hidden' &&
          !form.closest('[hidden], [aria-hidden="true"]');
        return {
          selector: __fixpilotGetSelector(form),
          id: form.id || '',
          action: form.getAttribute('action') || '',
          method: (form.getAttribute('method') || 'GET').toUpperCase(),
          visible: formVisible,
          fields,
          hasSubmitButton: Boolean(submitEl),
          submitSelector: submitEl ? __fixpilotGetSelector(submitEl) : null,
        };
      });
    })();`
  );

  throwIfAborted(signal);

  if (forms.length === 0) {
    return createModuleResult({
      moduleKey: MODULE_KEYS.FORMS,
      status: 'skipped',
      measurable: false,
      totalChecks: 0,
      passedChecks: 0,
      failedChecks: 0,
      needsReviewChecks: 0,
      skippedChecks: 0,
      summary: 'No <form> elements found on the page.',
      metrics: { formCount: 0 },
      issues: [],
      screenshots: [],
    });
  }

  const issues = [];
  const screenshots = [];
  const formLogs = [];
  let passedChecks = 0;
  let failedChecks = 0;
  let needsReviewChecks = 0;
  let skippedChecks = 0;

  for (let i = 0; i < forms.length; i += 1) {
    throwIfAborted(signal);
    const form = forms[i];

    const unlabeledFields = form.fields.filter(
      (f) =>
        f.visible &&
        !f.disabled &&
        f.type !== 'hidden' &&
        f.type !== 'submit' &&
        f.type !== 'button' &&
        !f.hasAccessibleLabel
    );

    if (unlabeledFields.length > 0) {
      needsReviewChecks += 1;
      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.FORMS,
          title: `Form field(s) missing explicit label or aria-label`,
          severity: SEVERITY.LOW,
          verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
          affectedUrl: page.url() || targetUrl,
          affectedElement: unlabeledFields[0].selector,
          expectedBehavior: 'Form controls should have an associated <label> or aria-label for accessibility.',
          observedBehavior: `${unlabeledFields.length} visible input(s) in ${form.selector} lack <label> or aria-label.`,
          evidence: {
            formSelector: form.selector,
            unlabeledSelectors: unlabeledFields.map((f) => f.selector),
          },
          dedupeKey: `${MODULE_KEYS.FORMS}::unlabeled::${form.selector}`,
        })
      );
    }

    if (isPassiveExternal) {
      if (!form.hasSubmitButton) {
        needsReviewChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.FORMS,
            title: 'Form missing submit control',
            severity: SEVERITY.LOW,
            verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: page.url() || targetUrl,
            affectedElement: form.selector,
            expectedBehavior: 'Forms should provide a clear submit button.',
            observedBehavior: `Form ${form.selector} has no visible submit button; passive inspection cannot submit.`,
            evidence: { formSelector: form.selector, method: form.method, action: form.action },
            dedupeKey: `${MODULE_KEYS.FORMS}::no_submit::${form.selector}`,
          })
        );
      } else {
        passedChecks += 1;
      }
      formLogs.push({ selector: form.selector, mode: 'passive_inspected', fieldCount: form.fields.length });
      continue;
    }

    if (!form.visible) {
      skippedChecks += 1;
      formLogs.push({ selector: form.selector, mode: 'hidden_form_skipped' });
      continue;
    }

    if (isDestructiveForm(form)) {
      skippedChecks += 1;
      formLogs.push({ selector: form.selector, mode: 'destructive_skipped' });
      continue;
    }

    // Interactive authorized mode (e.g. DemoStore): fill synthetic safe values & submit
    const interactionLabel = `form: ${form.selector}`;
    const jsStartIdx = javascriptMonitor ? javascriptMonitor.getEventCount() : 0;
    const netStartIdx = networkMonitor ? networkMonitor.getAllRecords().length : 0;
    if (javascriptMonitor) javascriptMonitor.setInteraction(interactionLabel);
    if (networkMonitor) networkMonitor.setInteraction(interactionLabel);

    try {
      for (const field of form.fields) {
        if (!field.visible || field.disabled) continue;
        if (field.type === 'hidden' || field.type === 'submit' || field.type === 'button') continue;

        const loc = page.locator(field.selector).first();
        if (field.tag === 'select') {
          await loc.selectOption({ index: 1 }).catch(() => {});
        } else if (field.type === 'checkbox' || field.type === 'radio') {
          if (field.required) await loc.check().catch(() => {});
        } else {
          await loc.fill(syntheticValueForField(field), { timeout: 2000 }).catch(() => {});
        }
      }

      if (form.submitSelector) {
        await page.locator(form.submitSelector).first().click({ timeout: interactionTimeoutMs });
      } else {
        await page.locator(form.selector).first().evaluate((f) => f.requestSubmit());
      }

      await page.waitForTimeout(500);

      const newJsErrors = javascriptMonitor
        ? javascriptMonitor
            .getEventsSince(jsStartIdx)
            .filter((e) => e.level === 'error' && !e.message.startsWith('Failed to load resource:'))
        : [];
      const newNetRecords = networkMonitor ? networkMonitor.getAllRecords().slice(netStartIdx) : [];
      const failedRequests = newNetRecords.filter(
        (r) => !r.ok && !r.blockedByPolicy && !r.abortedByNavigation
      );

      const feedback = await page.evaluate((sel) => {
        const formEl = document.querySelector(sel);
        const scope = formEl?.parentElement || document.body;
        const alertEls = Array.from(
          scope.querySelectorAll('[role="alert"], .error, .form-error, .status-error, [data-form-status="error"]')
        ).filter((el) => {
          const st = window.getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && (el.innerText || '').trim().length > 0;
        });
        return {
          currentUrl: window.location.href,
          errorTexts: alertEls.map((el) => (el.innerText || '').trim()),
        };
      }, form.selector);

      if (failedRequests.length > 0) {
        failedChecks += 1;
        const req = failedRequests[0];
        const shot = await captureEvidenceScreenshot({
          page,
          locator: page.locator(form.selector).first(),
          scanId,
          label: `form_submit_error_${i}`,
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (shot) screenshots.push(shot);

        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.FORMS,
            title: `Form submission failed with HTTP ${req.status || req.statusText}`,
            severity: req.status >= 500 || !req.status ? SEVERITY.HIGH : SEVERITY.MEDIUM,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: sanitizeUrlForEvidence(req.url),
            affectedElement: form.selector,
            expectedBehavior: 'Submitting valid form inputs should succeed with HTTP 2xx.',
            observedBehavior: `Form ${form.selector} sent ${req.method} ${req.url} and received HTTP ${req.status || req.statusText}.`,
            evidence: {
              formSelector: form.selector,
              request: req,
              errorFeedback: feedback.errorTexts,
            },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.FORMS}::http_${req.status}::${form.selector}`,
          })
        );
        formLogs.push({ selector: form.selector, outcome: 'http_error', status: req.status });
      } else if (newJsErrors.length > 0) {
        failedChecks += 1;
        const shot = await captureEvidenceScreenshot({
          page,
          locator: page.locator(form.selector).first(),
          scanId,
          label: `form_js_error_${i}`,
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (shot) screenshots.push(shot);

        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.FORMS,
            title: `Form submission triggered JavaScript error`,
            severity: SEVERITY.HIGH,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: page.url() || targetUrl,
            affectedElement: form.selector,
            expectedBehavior: 'Submitting form should execute without runtime JS exceptions.',
            observedBehavior: `Submitting ${form.selector} triggered: ${newJsErrors[0].message}`,
            evidence: { formSelector: form.selector, error: newJsErrors[0] },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.FORMS}::js_error::${form.selector}`,
          })
        );
        formLogs.push({ selector: form.selector, outcome: 'js_error' });
      } else if (feedback.errorTexts.length > 0) {
        failedChecks += 1;
        const shot = await captureEvidenceScreenshot({
          page,
          locator: page.locator(form.selector).first(),
          scanId,
          label: `form_validation_error_${i}`,
          viewport: 'desktop',
          captureScreenshot,
          screenshotsDir,
        });
        if (shot) screenshots.push(shot);

        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.FORMS,
            title: `Form submission displayed an error state`,
            severity: SEVERITY.MEDIUM,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: page.url() || targetUrl,
            affectedElement: form.selector,
            expectedBehavior: 'Valid synthetic input submission should succeed without error alerts.',
            observedBehavior: `Form ${form.selector} displayed error: "${truncateString(feedback.errorTexts[0], 180)}".`,
            evidence: { formSelector: form.selector, errorTexts: feedback.errorTexts },
            screenshotFilename: shot?.filename || null,
            dedupeKey: `${MODULE_KEYS.FORMS}::feedback_error::${form.selector}`,
          })
        );
        formLogs.push({ selector: form.selector, outcome: 'error_feedback' });
      } else {
        passedChecks += 1;
        formLogs.push({ selector: form.selector, outcome: 'passed' });
      }

      if (feedback.currentUrl !== initialUrl) {
        await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: LIMITS.NAVIGATION_TIMEOUT_MS }).catch(() => {});
      }
    } catch (err) {
      throwIfAborted(signal);
      needsReviewChecks += 1;
      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.FORMS,
          title: `Form "${form.selector}" interaction inconclusive`,
          severity: SEVERITY.LOW,
          verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
          affectedUrl: page.url() || targetUrl,
          affectedElement: form.selector,
          expectedBehavior: 'Form should allow synthetic testing in authorized mode.',
          observedBehavior: `Form test raised: ${truncateString(err?.message || 'Error', 180)}`,
          evidence: { formSelector: form.selector, error: err?.message },
          dedupeKey: `${MODULE_KEYS.FORMS}::inconclusive::${form.selector}`,
        })
      );
      formLogs.push({ selector: form.selector, outcome: 'inconclusive' });
    } finally {
      if (javascriptMonitor) javascriptMonitor.clearInteraction();
      if (networkMonitor) networkMonitor.clearInteraction();
    }
  }

  const totalConclusive = passedChecks + failedChecks + needsReviewChecks;
  const measurable = totalConclusive > 0;

  return createModuleResult({
    moduleKey: MODULE_KEYS.FORMS,
    status: !measurable ? 'skipped' : failedChecks > 0 || needsReviewChecks > 0 ? 'issues_found' : 'passed',
    measurable,
    totalChecks: totalConclusive + skippedChecks,
    passedChecks,
    failedChecks,
    needsReviewChecks,
    skippedChecks,
    summary: `Inspected ${forms.length} form(s) (${isPassiveExternal ? 'passive inspection' : 'interactive test'}): ${passedChecks} passed, ${failedChecks} failed, ${needsReviewChecks} need review.`,
    metrics: {
      mode: isPassiveExternal ? 'passive_external' : 'interactive',
      formCount: forms.length,
      passedFormsCount: passedChecks,
      failedFormsCount: failedChecks,
      needsReviewFormsCount: needsReviewChecks,
      forms: formLogs,
    },
    issues,
    screenshots,
  });
}
