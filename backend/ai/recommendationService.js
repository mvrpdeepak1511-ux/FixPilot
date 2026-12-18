import { CATEGORY_LABELS, MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import { prioritizeAndCapIssues } from './prompts.js';

const MODULE_TEMPLATES = Object.freeze({
  [MODULE_KEYS.JAVASCRIPT]: {
    simpleSummary: 'A JavaScript runtime error occurred in the browser, which can break interactive features.',
    rootCause:
      'An uncaught exception, undefined symbol reference, or unhandled promise rejection occurred during script execution or user interaction.',
    solution:
      'Inspect the failing call site and add defensive null/definition checks, ensure required modules/variables are initialized before use, and handle asynchronous errors cleanly.',
    steps: [
      'Open Chrome DevTools Console and reproduce the interaction or page load.',
      'Inspect the top stack frame and verify all referenced variables and imports are defined.',
      'Add defensive guards and error boundaries, then re-test the affected user flow.',
    ],
    impact: 'Interactive flows and downstream scripts may halt unexpectedly for visitors.',
  },
  [MODULE_KEYS.NETWORK]: {
    simpleSummary: 'A network or API request failed or returned an error status.',
    rootCause:
      'The target backend endpoint returned an error response (4xx/5xx), timed out, or failed due to availability or CORS/routing issues.',
    solution:
      'Verify the endpoint route, server health, upstream dependencies, and client error handling so users receive graceful fallbacks instead of failed requests.',
    steps: [
      'Inspect the failing request URL, HTTP method, and status code in the Network panel.',
      'Check server-side route handlers and upstream service health for the failing endpoint.',
      'Add user-facing error handling and retry/fallback UI when requests fail.',
    ],
    impact: 'Dynamic data loading, submissions, or assets fail to reach the browser.',
  },
  [MODULE_KEYS.FORMS]: {
    simpleSummary: 'A form failed to submit properly or lacks clear validation/accessibility.',
    rootCause:
      'The form submission endpoint failed, client-side validation blocked submission unexpectedly, or form controls are missing accessible labels.',
    solution:
      'Ensure the form action/API handler returns a valid 2xx response on valid input, display clear inline feedback, and associate every input with a visible label.',
    steps: [
      'Submit the form with sample valid data while monitoring the DevTools Network and Console tabs.',
      'Confirm the form endpoint processes the payload and returns an expected status code.',
      'Verify each input has an associated <label> or aria-label and visible validation messaging.',
    ],
    impact: 'Users may be unable to sign in, send inquiries, or complete key conversions.',
  },
  [MODULE_KEYS.BUTTONS]: {
    simpleSummary: 'An interactive button did not produce a reliable response or is obstructed/inaccessible.',
    rootCause:
      'The click handler may be missing, throwing a runtime error, disabled without clear state, or covered by an overlapping element.',
    solution:
      'Verify the button click handler executes without exceptions, ensure the control is not obscured by another layout layer, and provide an accessible name.',
    steps: [
      'Inspect the element in DevTools to verify pointer-events, z-index, and disabled attributes.',
      'Trigger a click with DevTools Console open to check for uncaught JavaScript errors.',
      'Confirm the expected DOM update, modal transition, or navigation occurs after activation.',
    ],
    impact: 'Key user actions (such as login, checkout, or navigation triggers) may fail to respond.',
  },
  [MODULE_KEYS.LINKS]: {
    simpleSummary: 'A link points to a missing, broken, or unreachable destination.',
    rootCause:
      'The target route may have been moved or removed, the href path contains a typo, or the destination server returned an HTTP error.',
    solution:
      'Update the link href to the valid destination URL, restore the missing route, or configure a proper HTTP 301/302 redirect.',
    steps: [
      'Check the anchor href attribute and compare it against your intended application routes.',
      'Test the destination URL directly to confirm whether it returns HTTP 2xx/3xx.',
      'Update the link or add a server redirect, then re-run link checks.',
    ],
    impact: 'Visitors clicking this link hit dead ends or error pages, hurting trust and SEO.',
  },
  [MODULE_KEYS.IMAGES]: {
    simpleSummary: 'An image failed to load or rendered with zero dimensions.',
    rootCause:
      'The image file path is missing or incorrect (404), blocked by permissions/network policy, or corrupted.',
    solution:
      'Verify the image asset exists at the referenced path, fix the src URL, and provide descriptive alt text and explicit width/height attributes.',
    steps: [
      'Inspect the <img> element src attribute and check its network status in DevTools.',
      'Confirm the asset exists in your public assets directory with the exact filename and casing.',
      'Add explicit width and height attributes to prevent layout shifts while loading.',
    ],
    impact: 'Broken product or content imagery degrades visual quality and user confidence.',
  },
  [MODULE_KEYS.RESPONSIVE]: {
    simpleSummary: 'The page layout has responsiveness or mobile usability issues on smaller screens.',
    rootCause:
      'Fixed-width elements, missing viewport meta configuration, overflowing containers, or undersized tap targets exceed the viewport width.',
    solution:
      'Replace fixed pixel widths with fluid CSS rules (max-width: 100%, flex/grid wrapping), ensure a proper viewport meta tag is present, and size interactive targets to at least 44x44px.',
    steps: [
      'Emulate mobile (390x844) and tablet (768x1024) viewports in Chrome DevTools.',
      'Identify elements whose bounding box extends past document.documentElement.clientWidth.',
      'Apply responsive CSS constraints (max-width: 100%, overflow handling, or media queries).',
    ],
    impact: 'Mobile and tablet visitors experience horizontal scrolling, clipped content, or awkward taps.',
  },
  [MODULE_KEYS.PERFORMANCE]: {
    simpleSummary: 'Page loading speed or asset delivery is slower than recommended laboratory thresholds.',
    rootCause:
      'Render-blocking scripts/stylesheets, slow server response time (TTFB), or large unoptimized resources delay First Contentful Paint or Largest Contentful Paint.',
    solution:
      'Eliminate or defer render-blocking resources in <head>, compress and cache static assets, and optimize slow API or asset responses.',
    steps: [
      'Review the Network waterfall for slow (>1000ms) or render-blocking assets in <head>.',
      'Defer non-critical scripts, preload critical hero resources, and enable HTTP caching/compression.',
      'Re-measure TTFB, FCP, and LCP under consistent laboratory conditions.',
    ],
    impact: 'Slow initial rendering increases bounce risk and delays user interaction.',
  },
  [MODULE_KEYS.LAYOUT_STABILITY]: {
    simpleSummary: 'Page elements shifted unexpectedly after initial render (Cumulative Layout Shift).',
    rootCause:
      'Dynamically injected banners, ads, or media loaded after initial paint without reserved layout dimensions pushed existing content downward.',
    solution:
      'Reserve explicit space (min-height or aspect-ratio) for late-loading banners and media, or insert dynamic notifications without displacing visible content.',
    steps: [
      'Record a Performance trace in Chrome DevTools and inspect Layout Shift entries.',
      'Identify the DOM elements inserted or resized after first paint without reserved space.',
      'Add fixed/minimum container height or CSS aspect-ratio placeholders before content loads.',
    ],
    impact: 'Unexpected page jumps cause misclicks and a jarring reading experience.',
  },
});

function getTemplateForModule(moduleKey) {
  return (
    MODULE_TEMPLATES[moduleKey] || {
      simpleSummary: 'A diagnostic check detected an issue affecting site reliability or user experience.',
      rootCause: 'Observed behavior differed from the expected baseline during automated browser inspection.',
      solution: 'Review the observed behavior and technical evidence, then update the affected component.',
      steps: [
        'Reproduce the issue manually in a browser with DevTools open.',
        'Inspect the affected element or network resource listed in the evidence.',
        'Verify the fix with a follow-up FixPilot scan.',
      ],
      impact: 'May degrade reliability, usability, or visual quality.',
    }
  );
}

/**
 * Generates a deterministic, grounded explanation object for a single normalized issue.
 */
export function buildRuleBasedExplanation(issue) {
  const template = getTemplateForModule(issue?.moduleKey);
  const isNeedsReview = issue?.verificationStatus === VERIFICATION_STATUS.NEEDS_REVIEW;
  const targetRef = issue?.affectedElement
    ? `element "${issue.affectedElement}"`
    : issue?.affectedUrl
      ? `URL "${issue.affectedUrl}"`
      : 'the inspected page';

  const reviewPrefix = isNeedsReview
    ? 'Automated checks flagged a potential issue requiring manual confirmation: '
    : '';

  const simpleExplanation = `${reviewPrefix}${template.simpleSummary} Observed on ${targetRef}: ${
    issue?.observedBehavior || issue?.title || 'unexpected behavior detected'
  }.`;

  const evidenceBits = [];
  if (issue?.affectedUrl) evidenceBits.push(`URL: ${issue.affectedUrl}`);
  if (issue?.affectedElement) evidenceBits.push(`Selector: ${issue.affectedElement}`);
  if (issue?.evidence?.statusCode) evidenceBits.push(`HTTP Status: ${issue.evidence.statusCode}`);
  if (issue?.evidence?.cls !== undefined) evidenceBits.push(`CLS: ${issue.evidence.cls}`);
  if (issue?.evidence?.durationMs !== undefined) evidenceBits.push(`Duration: ${issue.evidence.durationMs}ms`);

  const technicalExplanation = [
    `[${issue?.category || CATEGORY_LABELS[issue?.moduleKey] || 'Diagnostics'}]`,
    issue?.expectedBehavior ? `Expected: ${issue.expectedBehavior}` : null,
    issue?.observedBehavior ? `Observed: ${issue.observedBehavior}` : null,
    evidenceBits.length > 0 ? `Evidence (${evidenceBits.join(', ')}).` : null,
    isNeedsReview ? 'Verification status is needs_review; confirm manually before taking action.' : null,
  ]
    .filter(Boolean)
    .join(' ');

  return {
    issueId: issue.id,
    simpleExplanation,
    technicalExplanation,
    possibleRootCause: template.rootCause,
    suggestedSolution: template.solution,
    troubleshootingSteps: template.steps,
  };
}

function formatHealthContext(health, summary) {
  if (!health || health.insufficientData || health.overallScore === null || health.overallScore === undefined) {
    return 'Insufficient data was available to compute a reliable overall health score';
  }
  const coverage = Number.isFinite(health.measurableCoverage) ? ` (${health.measurableCoverage}% coverage)` : '';
  const totalIssues = summary?.totalIssues ?? 0;
  return `Health score is ${health.overallScore}/100 (${health.classification || 'Rated'})${coverage} with ${totalIssues} detected issue${totalIssues === 1 ? '' : 's'}`;
}

/**
 * Generates a complete deterministic rule-based diagnosis adhering to the AI Diagnosis Schema.
 */
export function generateFallbackDiagnosis({
  targetUrl = '',
  health = null,
  summary = null,
  performance = null,
  responsiveness = null,
  issues = [],
  reason = 'Rule-based diagnostic fallback active.',
} = {}) {
  const safeIssues = Array.isArray(issues) ? issues.filter((i) => i && typeof i.id === 'string') : [];
  const prioritized = prioritizeAndCapIssues(safeIssues, safeIssues.length);

  const criticalCount = safeIssues.filter((i) => i.severity === SEVERITY.CRITICAL).length;
  const highCount = safeIssues.filter((i) => i.severity === SEVERITY.HIGH).length;
  const confirmedCount = safeIssues.filter((i) => i.verificationStatus === VERIFICATION_STATUS.CONFIRMED).length;
  const needsReviewCount = safeIssues.filter((i) => i.verificationStatus === VERIFICATION_STATUS.NEEDS_REVIEW).length;

  let executiveSummary;
  if (safeIssues.length === 0) {
    executiveSummary = `Rule-based analysis for ${targetUrl || 'the target website'}: ${formatHealthContext(
      health,
      summary
    )}. Automated checks completed without confirmed functional, network, or layout failures.`;
  } else {
    const severityNote = [
      criticalCount > 0 ? `${criticalCount} critical` : null,
      highCount > 0 ? `${highCount} high` : null,
    ]
      .filter(Boolean)
      .join(' and ');

    const perfNote =
      performance?.metrics?.lcpMs !== undefined && performance?.metrics?.lcpMs !== null
        ? ` Laboratory LCP measured ${Math.round(performance.metrics.lcpMs)}ms.`
        : '';

    executiveSummary = `Rule-based analysis for ${targetUrl || 'the target website'}: ${formatHealthContext(
      health,
      summary
    )}. Findings include ${confirmedCount} confirmed issue${confirmedCount === 1 ? '' : 's'} and ${needsReviewCount} item${
      needsReviewCount === 1 ? '' : 's'
    } marked for review${severityNote ? ` (${severityNote} severity)` : ''}.${perfNote}`;
  }

  const highestPriorityProblems = prioritized.slice(0, 5).map((issue) => {
    const template = getTemplateForModule(issue.moduleKey);
    return {
      issueId: issue.id,
      title: issue.title || 'Detected issue',
      severity: issue.severity || SEVERITY.MEDIUM,
      reason: issue.observedBehavior || template.simpleSummary,
      impact: template.impact,
    };
  });

  const recommendedRepairOrder = prioritized.slice(0, 8).map((issue, idx) => {
    const template = getTemplateForModule(issue.moduleKey);
    return {
      step: idx + 1,
      issueId: issue.id,
      category: issue.category || CATEGORY_LABELS[issue.moduleKey] || 'General',
      title: `Resolve: ${issue.title || issue.moduleKey}`,
      rationale: `${issue.severity?.toUpperCase() || 'MEDIUM'} severity (${
        issue.verificationStatus || 'confirmed'
      }). ${template.solution}`,
    };
  });

  const rootCauseSet = new Set();
  for (const issue of prioritized) {
    const template = getTemplateForModule(issue.moduleKey);
    rootCauseSet.add(template.rootCause);
  }
  if (rootCauseSet.size === 0 && health?.insufficientData) {
    rootCauseSet.add('Target page did not yield enough measurable diagnostic checks for full scoring.');
  }

  const recommendations = new Set();
  for (const issue of prioritized.slice(0, 6)) {
    const template = getTemplateForModule(issue.moduleKey);
    recommendations.add(template.solution);
  }
  if (performance?.metrics?.lcpMs > 2500 || performance?.metrics?.fcpMs > 1800) {
    recommendations.add(
      'Optimize critical rendering path assets and slow network responses to bring laboratory LCP (<=2500ms) and FCP (<=1800ms) into healthy ranges.'
    );
  }
  const hasOverflow =
    Boolean(responsiveness?.hasHorizontalOverflow) ||
    (Array.isArray(responsiveness?.viewports) && responsiveness.viewports.some((vp) => vp?.overflowDetected));
  if (hasOverflow) {
    recommendations.add(
      'Eliminate horizontal overflow across mobile/tablet viewports by replacing fixed-width containers with responsive fluid layouts.'
    );
  }
  if (recommendations.size === 0) {
    recommendations.add(
      'Continue running periodic FixPilot scans after deployments to catch regressions in links, forms, scripts, and Web Vitals.'
    );
  }

  const issueExplanations = {};
  for (const issue of safeIssues) {
    issueExplanations[issue.id] = buildRuleBasedExplanation(issue);
  }

  return {
    status: 'fallback',
    source: 'rule-based',
    model: 'rule-based',
    generatedAt: new Date().toISOString(),
    fallbackReason: reason,
    executiveSummary,
    highestPriorityProblems,
    recommendedRepairOrder,
    possibleRootCauses: Array.from(rootCauseSet),
    improvementRecommendations: Array.from(recommendations),
    issueExplanations,
  };
}
