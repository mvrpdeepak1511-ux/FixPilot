import { z } from 'zod';
import { requestStructuredDiagnosis } from '../ai/geminiClient.js';
import { env } from '../config/environment.js';
import { sanitizeObject, sanitizeText, sanitizeUrl } from '../security/dataSanitizer.js';
import { MODULE_KEYS } from '../utils/constants.js';
import { generateId } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('repairService');

const RepairPatchSchema = z.object({
  issueId: z.string().trim().min(1),
  fileHint: z.string().trim().min(1),
  language: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  beforeCode: z.string().trim().min(1),
  afterCode: z.string().trim().min(1),
  verificationSteps: z.array(z.string().trim().min(1)).min(1).max(6),
});

const AiRepairPayloadSchema = z.object({
  patches: z.array(RepairPatchSchema).default([]),
});

const REPAIR_JSON_SCHEMA = {
  type: 'object',
  properties: {
    patches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          issueId: { type: 'string' },
          fileHint: { type: 'string' },
          language: { type: 'string' },
          summary: { type: 'string' },
          beforeCode: { type: 'string' },
          afterCode: { type: 'string' },
          verificationSteps: { type: 'array', items: { type: 'string' } },
        },
        required: [
          'issueId',
          'fileHint',
          'language',
          'summary',
          'beforeCode',
          'afterCode',
          'verificationSteps',
        ],
      },
    },
  },
  required: ['patches'],
};

function buildUnifiedDiff(fileHint, beforeCode, afterCode) {
  const beforeLines = String(beforeCode || '').split(/\r?\n/).map((l) => `- ${l}`);
  const afterLines = String(afterCode || '').split(/\r?\n/).map((l) => `+ ${l}`);
  return [
    `--- a/${fileHint}`,
    `+++ b/${fileHint}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...beforeLines,
    ...afterLines,
  ].join('\n');
}

function buildRuleBasedPatch(issue, targetUrl) {
  const selector = issue.affectedElement || 'element';
  const url = issue.affectedUrl || targetUrl || '/';
  let pathname = '/';
  try {
    pathname = new URL(url, 'https://example.com').pathname || '/';
  } catch {
    pathname = '/';
  }

  switch (issue.moduleKey) {
    case MODULE_KEYS.LINKS:
      return {
        fileHint: `src/routes${pathname === '/' ? '/index' : pathname}.html`,
        language: 'html',
        summary: `Replace broken destination (${pathname}) with a valid route or add a 301 redirect.`,
        beforeCode: `<a href="${pathname}">Link</a>`,
        afterCode: `<a href="/valid-destination" rel="noopener">Link</a>`,
        verificationSteps: [
          `Update the href attribute on ${selector} to point to an active 200 OK route.`,
          'Alternatively configure a server 301 redirect from the broken path.',
          'Re-run FixPilot to confirm HTTP 200/3xx status.',
        ],
      };

    case MODULE_KEYS.IMAGES:
      return {
        fileHint: 'public/assets/images (or HTML template)',
        language: 'html',
        summary: `Restore missing image asset or update src and add explicit dimensions + fallback handler.`,
        beforeCode: `<img src="${pathname}" alt="Image">`,
        afterCode: `<img src="/assets/images/placeholder-verified.webp" alt="Descriptive alt text" width="800" height="450" loading="lazy" onerror="this.onerror=null;this.src='/assets/images/fallback.png';">`,
        verificationSteps: [
          `Verify the asset at ${pathname} exists in your static build output.`,
          'Add explicit width/height attributes to prevent CLS shifts.',
          'Re-run FixPilot Image Integrity check.',
        ],
      };

    case MODULE_KEYS.BUTTONS:
      return {
        fileHint: 'frontend/js/handlers.js',
        language: 'javascript',
        summary: `Bind an explicit click handler and accessible label to ${selector}.`,
        beforeCode: `<button id="${selector.replace(/^#/, '')}" type="button">Action</button>`,
        afterCode: `document.querySelector(${JSON.stringify(selector)})?.addEventListener('click', async (event) => {\n  event.preventDefault();\n  // Execute expected UI/API action and update DOM state\n});`,
        verificationSteps: [
          `Ensure ${selector} is not obstructed by overlapping elements or disabled unintentionally.`,
          'Verify clicking the button updates the DOM or triggers the expected network call without console errors.',
        ],
      };

    case MODULE_KEYS.FORMS:
      return {
        fileHint: 'backend/routes/formHandler.js',
        language: 'javascript',
        summary: `Fix form action endpoint (${pathname}) error handling and client validation.`,
        beforeCode: `<form action="${pathname}" method="post">...</form>`,
        afterCode: `app.post(${JSON.stringify(pathname)}, async (req, res) => {\n  try {\n    // Validate payload and process submission\n    return res.status(200).json({ ok: true });\n  } catch (err) {\n    return res.status(400).json({ error: 'Unable to process form submission' });\n  }\n});`,
        verificationSteps: [
          `Ensure POST ${pathname} returns HTTP 2xx on valid payloads and 4xx with a JSON message on invalid inputs.`,
          'Add client-side required/type attributes and accessible error feedback.',
        ],
      };

    case MODULE_KEYS.JAVASCRIPT:
      return {
        fileHint: 'frontend/js/app.js',
        language: 'javascript',
        summary: `Guard undefined references and handle runtime exceptions safely.`,
        beforeCode: `// Uncaught runtime error: ${sanitizeText(issue.observedBehavior || issue.title, 140)}`,
        afterCode: `try {\n  if (typeof targetHandler === 'function') {\n    targetHandler();\n  }\n} catch (err) {\n  console.error('Handled runtime error:', err);\n}`,
        verificationSteps: [
          'Define or import the missing symbol before invoking it.',
          'Add null/type guards and verify zero uncaught pageerror events in FixPilot.',
        ],
      };

    case MODULE_KEYS.NETWORK:
      return {
        fileHint: `backend/routes${pathname}.js`,
        language: 'javascript',
        summary: `Stabilize failing API endpoint (${pathname}) and add graceful client fallback.`,
        beforeCode: `fetch(${JSON.stringify(pathname)}).then((r) => r.json());`,
        afterCode: `const res = await fetch(${JSON.stringify(pathname)});\nif (!res.ok) {\n  throw new Error(\`API error: \${res.status}\`);\n}\nconst data = await res.json();`,
        verificationSteps: [
          `Inspect server logs for ${pathname} and fix the 4xx/5xx handler.`,
          'Add retry/fallback UI on the client so failed requests do not break rendering.',
        ],
      };

    case MODULE_KEYS.RESPONSIVE:
      return {
        fileHint: 'frontend/css/responsive.css',
        language: 'css',
        summary: `Prevent horizontal overflow and ensure responsive container sizing on mobile/tablet.`,
        beforeCode: `${selector} {\n  width: 640px;\n}`,
        afterCode: `html, body {\n  overflow-x: clip;\n}\n\n${selector} {\n  width: 100%;\n  max-width: 100%;\n  box-sizing: border-box;\n}`,
        verificationSteps: [
          'Verify document.documentElement.scrollWidth <= window.innerWidth at 390x844 and 768x1024.',
          'Ensure interactive targets are at least 44x44px on touch viewports.',
        ],
      };

    case MODULE_KEYS.PERFORMANCE:
      return {
        fileHint: 'frontend/index.html',
        language: 'html',
        summary: `Defer render-blocking scripts/styles and preload critical LCP assets.`,
        beforeCode: `<script src="/assets/bundle.js"></script>`,
        afterCode: `<link rel="preload" as="image" href="/assets/hero.webp" fetchpriority="high">\n<script src="/assets/bundle.js" defer></script>`,
        verificationSteps: [
          'Add defer/async to non-critical scripts and compress large images to WebP/AVIF.',
          'Enable gzip/brotli compression and HTTP caching headers on static assets.',
        ],
      };

    case MODULE_KEYS.LAYOUT_STABILITY:
    default:
      return {
        fileHint: 'frontend/css/layout.css',
        language: 'css',
        summary: `Reserve explicit dimensions for dynamic banners, images, and async containers to eliminate CLS.`,
        beforeCode: `${selector} {\n  height: auto;\n}`,
        afterCode: `${selector} {\n  min-height: 120px;\n  aspect-ratio: 16 / 9;\n  contain: layout;\n}`,
        verificationSteps: [
          'Set explicit width/height or aspect-ratio on media and async-loaded banners.',
          'Re-run FixPilot Layout Stability check to verify CLS <= 0.10.',
        ],
      };
  }
}

async function generateAiPatches({ targetUrl, issues }, signal) {
  const capped = issues.slice(0, 12).map((issue) => ({
    id: issue.id,
    moduleKey: issue.moduleKey,
    title: sanitizeText(issue.title, 200),
    severity: issue.severity,
    affectedUrl: sanitizeUrl(issue.affectedUrl || targetUrl),
    affectedElement: sanitizeText(issue.affectedElement || '', 200),
    expectedBehavior: sanitizeText(issue.expectedBehavior || '', 240),
    observedBehavior: sanitizeText(issue.observedBehavior || '', 300),
    evidence: sanitizeObject(issue.evidence || {}),
  }));

  const systemInstruction = [
    'You are FixPilot Auto-Repair Engineer.',
    'Generate minimal, production-ready code patches ONLY for the provided verified website issue IDs.',
    'Do NOT invent issue IDs. Use exact issueId values from the input.',
    'Return valid JSON matching the requested schema.',
  ].join(' ');

  const input = JSON.stringify({
    targetUrl: sanitizeUrl(targetUrl),
    issues: capped,
  });

  const response = await requestStructuredDiagnosis({
    systemInstruction,
    input,
    jsonSchema: REPAIR_JSON_SCHEMA,
    signal,
  });

  const parsed = JSON.parse(response.rawText);
  const validated = AiRepairPayloadSchema.safeParse(parsed);
  if (!validated.success) {
    throw new Error('Gemini repair payload failed schema validation');
  }

  const byId = new Map();
  for (const patch of validated.data.patches) {
    byId.set(patch.issueId, patch);
  }
  return { byId, model: response.model };
}

/**
 * Generates an actionable, issue-grounded Repair Plan with code patches & unified diffs.
 */
export async function generateRepairPlan(
  { report, issueId = null } = {},
  options = {}
) {
  const allIssues = Array.isArray(report?.issues) ? report.issues : [];
  const targetIssues = issueId
    ? allIssues.filter((i) => i.id === issueId)
    : allIssues;

  const targetUrl = report?.targetUrl || '';
  const aiEnabled = options.aiEnabled !== undefined ? Boolean(options.aiEnabled) : env.AI_ENABLED;
  const apiKey = options.apiKey !== undefined ? String(options.apiKey || '') : env.GEMINI_API_KEY;

  let aiPatchMap = new Map();
  let source = 'rule-based';
  let model = null;

  if (targetIssues.length > 0 && aiEnabled && apiKey.trim()) {
    try {
      const aiRes = await generateAiPatches(
        { targetUrl, issues: targetIssues },
        options.signal
      );
      aiPatchMap = aiRes.byId;
      if (aiPatchMap.size > 0) {
        source = 'gemini';
        model = aiRes.model || env.GEMINI_MODEL;
      }
    } catch (err) {
      logger.warn('Gemini repair generation failed; falling back to deterministic patches', {
        error: err?.message,
      });
    }
  }

  const patches = targetIssues.map((issue) => {
    const aiPatch = aiPatchMap.get(issue.id);
    const base = aiPatch || buildRuleBasedPatch(issue, targetUrl);
    const unifiedDiff = buildUnifiedDiff(base.fileHint, base.beforeCode, base.afterCode);

    return {
      issueId: issue.id,
      title: issue.title,
      severity: issue.severity,
      moduleKey: issue.moduleKey,
      category: issue.category,
      affectedUrl: issue.affectedUrl || targetUrl,
      affectedElement: issue.affectedElement || null,
      fileHint: base.fileHint,
      language: base.language,
      summary: base.summary,
      beforeCode: base.beforeCode,
      afterCode: base.afterCode,
      unifiedDiff,
      verificationSteps: base.verificationSteps,
      source: aiPatch ? 'gemini' : 'rule-based',
      status: 'ready',
    };
  });

  const combinedDiff = patches
    .map((p) => `# Issue: ${p.title} (${p.severity.toUpperCase()} - ${p.issueId})\n${p.unifiedDiff}`)
    .join('\n\n');

  return {
    repairId: generateId('rep'),
    scanId: report?.scanId || '',
    targetUrl,
    generatedAt: new Date().toISOString(),
    source,
    model,
    totalIssuesAddressed: patches.length,
    patches,
    combinedDiff,
  };
}
