import fs from 'node:fs/promises';
import path from 'node:path';
import { generateDiagnosis } from '../ai/diagnosisService.js';
import { env, ROOT_DIR } from '../config/environment.js';
import { LIMITS } from '../config/limits.js';
import { createBrowserRequestGuard, evaluateTargetPolicy } from '../security/requestPolicy.js';
import { sanitizeText } from '../security/dataSanitizer.js';
import { validateTargetUrl } from '../security/urlValidator.js';
import { createJavascriptMonitor } from '../testing/javascriptMonitor.js';
import { createLayoutStabilityTester } from '../testing/layoutStabilityTester.js';
import { createNetworkMonitor } from '../testing/networkMonitor.js';
import { createPerformanceTester } from '../testing/performanceTester.js';
import { runButtonTester } from '../testing/buttonTester.js';
import { runFormTester } from '../testing/formTester.js';
import { runImageChecker } from '../testing/imageChecker.js';
import { runLinkChecker } from '../testing/linkChecker.js';
import { runResponsiveTester } from '../testing/responsiveTester.js';
import { MODES, MODULE_KEYS, SCAN_STATES } from '../utils/constants.js';
import { isAbortError, sanitizeFilename } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';
import { generateRepairPlan } from './repairService.js';
import {
  closeBrowser,
  closeContext,
  createModuleResult,
  createScanContext,
  launchBrowser,
  throwIfAborted,
} from './browserManager.js';
import { buildDeterministicIssueId, normalizeAndDeduplicateIssues } from './evidenceService.js';
import { buildReport } from './reportService.js';
import {
  emitEvent,
  getElapsedMs,
  saveReport,
  updateStageStatus,
} from './scanManager.js';
import { calculateHealthScore } from './scoringService.js';
import {
  buildScreenshotUrl,
  captureElementScreenshot,
  capturePageScreenshot,
} from './screenshotService.js';

const logger = createLogger('ScanOrchestrator');

async function loadDemoTestConfig() {
  try {
    const configPath = path.join(ROOT_DIR, 'demo-store', 'test-config.json');
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw);

    const rawButtons = Array.isArray(parsed.buttons)
      ? parsed.buttons
      : Array.isArray(parsed.interactiveTargets?.safeButtons)
        ? parsed.interactiveTargets.safeButtons
        : [];

    const buttons = rawButtons.map((btn) => ({
      ...btn,
      expectedChange: btn.expectedChange ?? true,
      expectedBehavior: btn.expectedBehavior || btn.expectedOutcome || '',
    }));

    return { ...parsed, buttons };
  } catch {
    return null;
  }
}

function makeScreenshotAdapter(scan) {
  let shotCounter = 0;

  return async function captureScreenshot({ page, locator = null, label = 'capture', viewport = 'desktop', fullPage = false }) {
    shotCounter += 1;
    const filename = `${sanitizeFilename(label)}_${shotCounter}.png`;
    if (locator) {
      return captureElementScreenshot(locator, page, scan.scanId, filename, {
        label,
        viewport,
        sessionToken: scan.sessionToken,
      });
    }
    return capturePageScreenshot(page, scan.scanId, filename, {
      label,
      viewport,
      fullPage,
      sessionToken: scan.sessionToken,
    });
  };
}

function formatLiveIssue(rawIssue, scan) {
  const dedupeKey = rawIssue.dedupeKey || `${rawIssue.moduleKey}::${rawIssue.title}`;
  return {
    id: rawIssue.id || buildDeterministicIssueId(dedupeKey),
    moduleKey: rawIssue.moduleKey,
    category: rawIssue.category,
    title: rawIssue.title,
    severity: rawIssue.severity,
    verificationStatus: rawIssue.verificationStatus,
    affectedUrl: rawIssue.affectedUrl,
    affectedElement: rawIssue.affectedElement,
    screenshotUrl: rawIssue.screenshotFilename
      ? buildScreenshotUrl(scan.scanId, rawIssue.screenshotFilename, scan.sessionToken)
      : null,
  };
}

function countPendingStages(scan) {
  return scan.stages.filter((s) => s.status === 'pending' || s.status === 'running').length;
}

export async function runScan(scan, options = {}) {
  const deps = {
    validateTargetUrl,
    evaluateTargetPolicy,
    launchBrowser,
    createScanContext,
    closeContext,
    closeBrowser,
    createJavascriptMonitor,
    createNetworkMonitor,
    createPerformanceTester,
    createLayoutStabilityTester,
    runLinkChecker,
    runButtonTester,
    runImageChecker,
    runFormTester,
    runResponsiveTester,
    normalizeAndDeduplicateIssues,
    calculateHealthScore,
    generateDiagnosis,
    buildReport,
    ...options.deps,
  };

  const signal = scan.abortController.signal;
  let timedOut = false;
  const totalTimeoutMs = options.totalTimeoutMs ?? LIMITS.TOTAL_SCAN_TIMEOUT_MS;

  const masterTimer = setTimeout(() => {
    timedOut = true;
    scan.abortController.abort(new Error(`Scan exceeded total timeout of ${totalTimeoutMs}ms.`));
  }, totalTimeoutMs);
  if (typeof masterTimer.unref === 'function') {
    masterTimer.unref();
  }

  let browser = null;
  let context = null;
  let page = null;
  let jsMonitor = null;
  let netMonitor = null;
  let hasPartialFailure = false;
  let navigationFailed = false;

  scan.startedAt = new Date().toISOString();

  const emitStage = (stageKey, status, moduleKey = null) => {
    const stage = updateStageStatus(scan, stageKey, status, { moduleKey });
    scan.remainingChecks = countPendingStages(scan);
    emitEvent(scan.scanId, 'scan:stage', {
      scanId: scan.scanId,
      stageKey,
      label: stage?.label || stageKey,
      moduleKey,
      status: status === 'running' ? 'started' : status,
      progressPercent: scan.progressPercent,
      completedChecks: scan.completedChecks,
      remainingChecks: scan.remainingChecks,
      elapsedMs: getElapsedMs(scan),
    });
  };

  const runStage = async (stageKey, moduleKey, fn) => {
    throwIfAborted(signal);
    emitStage(stageKey, 'running', moduleKey);
    const result = await fn();
    emitStage(stageKey, 'completed', moduleKey);
    return result;
  };

  const recordModuleResult = (stageKey, moduleKey, result) => {
    scan.moduleResults[moduleKey] = result;
    const modChecks = Number(result.totalChecks || 0);
    scan.completedChecks += modChecks;
    scan.totalChecks = scan.completedChecks;
    scan.remainingChecks = countPendingStages(scan);

    const modIssues = Array.isArray(result.issues) ? result.issues : [];
    for (const rawIssue of modIssues) {
      scan.issuesCount += 1;
      emitEvent(scan.scanId, 'scan:issue', formatLiveIssue(rawIssue, scan));
    }

    emitEvent(scan.scanId, 'scan:module_complete', {
      scanId: scan.scanId,
      stageKey,
      moduleKey,
      status: result.status,
      measurable: result.measurable,
      totalChecks: result.totalChecks,
      passedChecks: result.passedChecks,
      failedChecks: result.failedChecks,
      needsReviewChecks: result.needsReviewChecks,
      skippedChecks: result.skippedChecks,
      summary: result.summary,
      progressPercent: scan.progressPercent,
      issuesCount: scan.issuesCount,
      elapsedMs: getElapsedMs(scan),
    });
  };

  const runModuleStage = async (stageKey, moduleKey, fn) => {
    throwIfAborted(signal);
    emitStage(stageKey, 'running', moduleKey);

    try {
      const result = await fn();
      emitStage(stageKey, 'completed', moduleKey);
      recordModuleResult(stageKey, moduleKey, result);
      return result;
    } catch (err) {
      if (isAbortError(err) || signal.aborted) {
        throw err;
      }

      hasPartialFailure = true;
      logger.warn(`Module ${moduleKey} failed non-fatally`, {
        scanId: scan.scanId,
        error: err?.message,
      });

      const fallbackResult = createModuleResult({
        moduleKey,
        status: 'unavailable',
        measurable: false,
        totalChecks: 0,
        passedChecks: 0,
        failedChecks: 0,
        needsReviewChecks: 0,
        skippedChecks: 1,
        summary: `Module unavailable: ${sanitizeText(err?.message || 'Unexpected error', 200)}`,
        metrics: { error: sanitizeText(err?.message || 'Module failed', 200) },
        issues: [],
        screenshots: [],
      });

      emitStage(stageKey, 'failed', moduleKey);
      recordModuleResult(stageKey, moduleKey, fallbackResult);
      return fallbackResult;
    }
  };

  try {
    let policy = options.policy || null;
    let requestGuard = null;

    // 1. Validate URL
    scan.status = SCAN_STATES.VALIDATING;
    await runStage('validating', null, async () => {
      const validated = await deps.validateTargetUrl(scan.targetUrl);
      if (!policy) {
        policy = deps.evaluateTargetPolicy(validated);
      }
      scan.isDemoTarget = policy.isDemoTarget;
      scan.isPassiveExternal = policy.isPassiveExternal;
      requestGuard = createBrowserRequestGuard();
    });

    const captureScreenshot = makeScreenshotAdapter(scan);
    const testConfig = policy.isDemoTarget ? await loadDemoTestConfig() : null;

    // 2. Launch Chromium & attach observers BEFORE navigation
    scan.status = SCAN_STATES.LAUNCHING;
    let perfTester = null;
    let clsTester = null;

    await runStage('launching', null, async () => {
      browser = await deps.launchBrowser({ signal });
      const ctxBundle = await deps.createScanContext(browser, {
        targetUrl: scan.targetUrl,
        requestPolicy: requestGuard,
        signal,
      });
      context = ctxBundle.context;
      page = await context.newPage();

      jsMonitor = deps.createJavascriptMonitor(page, { targetUrl: scan.targetUrl });
      netMonitor = deps.createNetworkMonitor(page, { targetUrl: scan.targetUrl });
      perfTester = deps.createPerformanceTester(page, { targetUrl: scan.targetUrl });
      clsTester = deps.createLayoutStabilityTester(page, { targetUrl: scan.targetUrl });

      await jsMonitor.attach();
      await netMonitor.attach();
      await perfTester.attach();
      await clsTester.attach();
    });

    // 3. Load target website
    scan.status = SCAN_STATES.RUNNING;
    await runStage('loading', null, async () => {
      const navResponse = await page.goto(scan.targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: LIMITS.NAVIGATION_TIMEOUT_MS,
      });
      await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});

      if (!navResponse) {
        navigationFailed = true;
      } else if (navResponse.status() >= 500) {
        const bodyLength = await page.evaluate(() => (document.body?.innerText || '').trim().length).catch(() => 0);
        if (bodyLength < 20) {
          navigationFailed = true;
        }
      }
    });

    // 4 & 5. Baseline Performance & CLS BEFORE interactive button/form tests
    await runModuleStage('performance', MODULE_KEYS.PERFORMANCE, () =>
      perfTester.collect({ signal, networkMonitor: netMonitor })
    );

    await runModuleStage('cls', MODULE_KEYS.LAYOUT_STABILITY, () =>
      clsTester.collect({ signal, waitAfterLoadMs: 1200 })
    );

    // 6. Broken Links
    await runModuleStage('links', MODULE_KEYS.LINKS, () =>
      deps.runLinkChecker(page, {
        targetUrl: scan.targetUrl,
        requestPolicy: requestGuard,
        signal,
      })
    );

    // 7. Image Integrity
    await runModuleStage('images', MODULE_KEYS.IMAGES, () =>
      deps.runImageChecker(page, {
        targetUrl: scan.targetUrl,
        networkMonitor: netMonitor,
        scanId: scan.scanId,
        captureScreenshot,
        screenshotsDir: env.SCREENSHOTS_DIR,
        signal,
      })
    );

    // 8. Button Functionality (interactive for DemoStore/authorized, passive for external)
    await runModuleStage('buttons', MODULE_KEYS.BUTTONS, () =>
      deps.runButtonTester(page, {
        targetUrl: scan.targetUrl,
        isPassiveExternal: policy.isPassiveExternal,
        javascriptMonitor: jsMonitor,
        networkMonitor: netMonitor,
        testConfig,
        scanId: scan.scanId,
        captureScreenshot,
        screenshotsDir: env.SCREENSHOTS_DIR,
        signal,
      })
    );

    // 9. Form Functionality
    await runModuleStage('forms', MODULE_KEYS.FORMS, () =>
      deps.runFormTester(page, {
        targetUrl: scan.targetUrl,
        isPassiveExternal: policy.isPassiveExternal,
        javascriptMonitor: jsMonitor,
        networkMonitor: netMonitor,
        scanId: scan.scanId,
        captureScreenshot,
        screenshotsDir: env.SCREENSHOTS_DIR,
        signal,
      })
    );

    // 10 & 11. Collect JavaScript & Network monitoring results (captures load + interaction events)
    await runModuleStage('javascript', MODULE_KEYS.JAVASCRIPT, () =>
      jsMonitor.collect({ signal })
    );

    await runModuleStage('network', MODULE_KEYS.NETWORK, () =>
      netMonitor.collect({ signal })
    );

    // 12. Mobile, Tablet, Desktop responsiveness & screenshots
    await runModuleStage('responsive', MODULE_KEYS.RESPONSIVE, () =>
      deps.runResponsiveTester(page, {
        targetUrl: scan.targetUrl,
        scanId: scan.scanId,
        captureScreenshot,
        screenshotsDir: env.SCREENSHOTS_DIR,
        signal,
      })
    );

    // 13. Deduplicate & Calculate Health Score
    scan.status = SCAN_STATES.ANALYZING;
    let issues = [];
    let health = null;

    await runStage('scoring', null, async () => {
      issues = deps.normalizeAndDeduplicateIssues(
        scan.moduleResults,
        scan.scanId,
        scan.sessionToken
      );
      health = deps.calculateHealthScore(scan.moduleResults, issues, {
        navigationFailed,
      });
      scan.issues = issues;
      scan.issuesCount = issues.length;
      scan.health = health;
    });

    // Build preliminary report sections for AI context
    const prelimReport = deps.buildReport({
      scan,
      moduleResults: scan.moduleResults,
      issues,
      health,
      aiDiagnosis: null,
    });

    // 14. AI Diagnosis (Gemini with automatic rule-based fallback)
    let aiDiagnosis = null;
    await runStage('ai', null, async () => {
      aiDiagnosis = await deps.generateDiagnosis(
        {
          targetUrl: scan.targetUrl,
          health,
          summary: prelimReport.summary,
          performance: prelimReport.performance,
          responsiveness: prelimReport.responsiveness,
          issues,
        },
        { signal }
      );
    });

    // 15. Finalize & Persist Report
    let finalReport = null;
    await runStage('report', null, async () => {
      scan.status = hasPartialFailure ? SCAN_STATES.PARTIAL : SCAN_STATES.COMPLETED;
      scan.completedAt = new Date().toISOString();
      scan.completedAtMs = Date.now();
      scan.progressPercent = 100;
      scan.currentStage = null;
      scan.currentStageLabel = hasPartialFailure ? 'Completed (Partial)' : 'Completed';
      scan.currentModule = null;
      scan.remainingChecks = 0;

      finalReport = deps.buildReport({
        scan,
        moduleResults: scan.moduleResults,
        issues,
        health,
        aiDiagnosis,
      });

      if (scan.mode === MODES.REPAIR) {
        finalReport.repairPlan = await generateRepairPlan(
          { report: finalReport },
          { signal }
        );
      }

      await saveReport(scan.scanId, finalReport);
    });

    emitEvent(scan.scanId, 'scan:complete', {
      scanId: scan.scanId,
      status: scan.status,
      progressPercent: 100,
      overallScore: health?.overallScore ?? null,
      classification: health?.classification || 'Insufficient Data',
      insufficientData: Boolean(health?.insufficientData),
      totalIssues: issues.length,
      criticalIssues: finalReport?.summary?.criticalIssues ?? 0,
      reportUrl: `/api/scans/${scan.scanId}/report`,
      elapsedMs: getElapsedMs(scan),
    });

    return finalReport;
  } catch (err) {
    scan.completedAt = new Date().toISOString();
    scan.completedAtMs = Date.now();

    if ((isAbortError(err) || signal.aborted) && !timedOut) {
      scan.status = SCAN_STATES.CANCELLED;
      scan.currentStageLabel = 'Cancelled';
      emitEvent(scan.scanId, 'scan:cancelled', {
        scanId: scan.scanId,
        status: SCAN_STATES.CANCELLED,
        progressPercent: scan.progressPercent,
        message: scan.cancelReason || 'Scan cancelled by user.',
        elapsedMs: getElapsedMs(scan),
      });
      return null;
    }

    const errorCode = timedOut
      ? 'SCAN_TIMEOUT'
      : err?.code && typeof err.code === 'string'
        ? err.code
        : 'SCAN_FAILED';
    const safeMessage = sanitizeText(err?.message || 'Scan failed unexpectedly.', 400);

    scan.status = SCAN_STATES.FAILED;
    scan.currentStageLabel = 'Failed';
    scan.error = { code: errorCode, message: safeMessage };

    logger.error('Scan failed fatally', {
      scanId: scan.scanId,
      code: errorCode,
      message: safeMessage,
    });

    emitEvent(scan.scanId, 'scan:error', {
      scanId: scan.scanId,
      status: SCAN_STATES.FAILED,
      progressPercent: scan.progressPercent,
      error: scan.error,
      elapsedMs: getElapsedMs(scan),
    });

    return null;
  } finally {
    clearTimeout(masterTimer);
    try {
      if (jsMonitor) jsMonitor.detach();
    } catch {
      // ignore
    }
    try {
      if (netMonitor) netMonitor.detach();
    } catch {
      // ignore
    }
    await deps.closeContext(context);
    await deps.closeBrowser(browser);
  }
}
