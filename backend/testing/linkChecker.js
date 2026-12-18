import { LIMITS } from '../config/limits.js';
import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import { safeUrlOrigin, truncateString } from '../utils/helpers.js';
import {
  BROWSER_SELECTOR_FN,
  createIssue,
  createModuleResult,
  sanitizeUrlForEvidence,
  throwIfAborted,
} from '../services/browserManager.js';

const SKIPPED_PROTOCOLS = ['mailto:', 'tel:', 'javascript:', 'sms:', 'data:', 'blob:'];

export async function runLinkChecker(page, options = {}) {
  const {
    targetUrl = page?.url() || '',
    requestPolicy = null,
    signal = null,
    maxLinks = LIMITS.MAX_LINKS_PER_SCAN,
    timeoutMs = LIMITS.LINK_CHECK_TIMEOUT_MS,
  } = options;

  throwIfAborted(signal);

  if (!page) {
    return createModuleResult({
      moduleKey: MODULE_KEYS.LINKS,
      status: 'unavailable',
      measurable: false,
      summary: 'Page instance unavailable for link checking.',
    });
  }

  const pageUrl = page.url() || targetUrl;
  const pageOrigin = safeUrlOrigin(pageUrl);

  const rawLinks = await page.evaluate(
    `(function() {
      ${BROWSER_SELECTOR_FN}
      return Array.from(document.querySelectorAll('a[href]')).map((el) => ({
        href: (el.getAttribute('href') || '').trim(),
        text: (el.innerText || el.textContent || '').trim().slice(0, 120),
        selector: __fixpilotGetSelector(el),
      }));
    })();`
  );

  throwIfAborted(signal);

  const skippedByProtocol = [];
  const candidates = [];
  const seenUrls = new Set();

  for (const link of rawLinks) {
    const rawHref = link.href;
    if (!rawHref || rawHref.startsWith('#')) {
      skippedByProtocol.push({ href: rawHref || '#', reason: 'anchor_or_empty' });
      continue;
    }

    const lower = rawHref.toLowerCase();
    const matchedSkip = SKIPPED_PROTOCOLS.find((p) => lower.startsWith(p));
    if (matchedSkip) {
      skippedByProtocol.push({ href: truncateString(rawHref, 80), reason: matchedSkip });
      continue;
    }

    let resolved;
    try {
      const urlObj = new URL(rawHref, pageUrl);
      if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
        skippedByProtocol.push({ href: truncateString(rawHref, 80), reason: urlObj.protocol });
        continue;
      }
      // Same-page hash-only navigation resolves to same URL without hash change
      urlObj.hash = '';
      resolved = urlObj.toString();
    } catch {
      skippedByProtocol.push({ href: truncateString(rawHref, 80), reason: 'invalid_url' });
      continue;
    }

    if (seenUrls.has(resolved)) continue;
    seenUrls.add(resolved);

    candidates.push({
      url: resolved,
      rawHref,
      text: link.text,
      selector: link.selector || `a[href="${rawHref.replace(/"/g, '\\"')}"]`,
      isFirstParty: safeUrlOrigin(resolved) === pageOrigin,
    });

    if (candidates.length >= maxLinks) break;
  }

  let passedChecks = 0;
  let failedChecks = 0;
  let needsReviewChecks = 0;
  let skippedChecks = skippedByProtocol.length;
  const issues = [];
  const testedLinks = [];

  const context = page.context();
  const CONCURRENCY = 5;

  async function checkSingleLink(item) {
    throwIfAborted(signal);

    if (typeof requestPolicy === 'function') {
      try {
        const decision = await requestPolicy(item.url, { resourceType: 'document', method: 'GET' });
        const allowed = typeof decision === 'boolean' ? decision : Boolean(decision?.allowed);
        if (!allowed) {
          skippedChecks += 1;
          testedLinks.push({
            url: sanitizeUrlForEvidence(item.url),
            status: 'skipped_policy',
            reason: decision?.reason || 'Blocked by outbound policy',
          });
          return;
        }
      } catch {
        skippedChecks += 1;
        return;
      }
    }

    try {
      const response = await context.request.get(item.url, {
        timeout: timeoutMs,
        maxRedirects: 5,
        failOnStatusCode: false,
      });

      const status = response.status();
      const safeUrl = sanitizeUrlForEvidence(item.url);
      testedLinks.push({ url: safeUrl, status, isFirstParty: item.isFirstParty });

      if (status >= 200 && status < 400) {
        passedChecks += 1;
        return;
      }

      if (status === 401 || status === 403 || status === 429 || status === 405) {
        needsReviewChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.LINKS,
            title: `Link returned HTTP ${status} (requires manual verification)`,
            severity: SEVERITY.LOW,
            verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: safeUrl,
            affectedElement: item.selector,
            expectedBehavior: 'Link destination should return HTTP 2xx or 3xx.',
            observedBehavior: `Destination returned HTTP ${status} (${status === 429 ? 'rate-limited' : 'access restricted or method restricted'}).`,
            evidence: {
              url: safeUrl,
              linkText: item.text,
              status,
              isFirstParty: item.isFirstParty,
            },
            dedupeKey: `${MODULE_KEYS.LINKS}::${safeUrl}::${status}`,
          })
        );
        return;
      }

      failedChecks += 1;
      const isServerErr = status >= 500;
      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.LINKS,
          title: `Broken link returns HTTP ${status}`,
          severity: item.isFirstParty || isServerErr ? SEVERITY.HIGH : SEVERITY.MEDIUM,
          verificationStatus: VERIFICATION_STATUS.CONFIRMED,
          affectedUrl: safeUrl,
          affectedElement: item.selector,
          expectedBehavior: 'Navigation link should return HTTP 2xx or 3xx.',
          observedBehavior: `Link "${item.text || item.rawHref}" returned HTTP ${status}.`,
          evidence: {
            url: safeUrl,
            rawHref: item.rawHref,
            linkText: item.text,
            status,
            isFirstParty: item.isFirstParty,
          },
          dedupeKey: `${MODULE_KEYS.LINKS}::${safeUrl}::${status}`,
        })
      );
    } catch (err) {
      throwIfAborted(signal);
      failedChecks += 1;
      const safeUrl = sanitizeUrlForEvidence(item.url);
      const errMsg = err?.message || 'Request failed or timed out';
      testedLinks.push({ url: safeUrl, status: 'error', error: errMsg });

      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.LINKS,
          title: 'Link request failed or timed out',
          severity: item.isFirstParty ? SEVERITY.HIGH : SEVERITY.MEDIUM,
          verificationStatus: VERIFICATION_STATUS.CONFIRMED,
          affectedUrl: safeUrl,
          affectedElement: item.selector,
          expectedBehavior: 'Navigation link should respond cleanly within timeout.',
          observedBehavior: `Link "${item.text || item.rawHref}" failed: ${errMsg}.`,
          evidence: {
            url: safeUrl,
            rawHref: item.rawHref,
            linkText: item.text,
            error: errMsg,
            isFirstParty: item.isFirstParty,
          },
          dedupeKey: `${MODULE_KEYS.LINKS}::${safeUrl}::timeout_or_error`,
        })
      );
    }
  }

  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    throwIfAborted(signal);
    const batch = candidates.slice(i, i + CONCURRENCY);
    await Promise.all(batch.map((item) => checkSingleLink(item)));
  }

  const totalChecked = passedChecks + failedChecks + needsReviewChecks;
  const measurable = totalChecked > 0;

  return createModuleResult({
    moduleKey: MODULE_KEYS.LINKS,
    status: !measurable ? 'skipped' : failedChecks > 0 || needsReviewChecks > 0 ? 'issues_found' : 'passed',
    measurable,
    totalChecks: totalChecked + skippedChecks,
    passedChecks,
    failedChecks,
    needsReviewChecks,
    skippedChecks,
    summary: measurable
      ? `Checked ${totalChecked} unique link(s): ${passedChecks} passed, ${failedChecks} broken, ${needsReviewChecks} need review (${skippedChecks} skipped).`
      : `No testable HTTP/HTTPS links found (${skippedChecks} non-HTTP/anchor links skipped).`,
    metrics: {
      discoveredLinksCount: rawLinks.length,
      uniqueHttpLinksCount: candidates.length,
      testedLinksCount: totalChecked,
      passedLinksCount: passedChecks,
      brokenLinksCount: failedChecks,
      needsReviewLinksCount: needsReviewChecks,
      skippedLinksCount: skippedChecks,
      testedLinks: testedLinks.slice(0, 30),
    },
    issues,
    screenshots: [],
  });
}
