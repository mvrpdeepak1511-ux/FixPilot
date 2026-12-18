import { describe, expect, it } from 'vitest';
import { generateDiagnosis } from '../../backend/ai/diagnosisService.js';
import {
  buildDiagnosisPrompt,
  MAX_PROMPT_ISSUES,
  prioritizeAndCapIssues,
  sanitizeStringForPrompt,
} from '../../backend/ai/prompts.js';
import { generateFallbackDiagnosis } from '../../backend/ai/recommendationService.js';
import {
  extractJsonFromText,
  validateDiagnosisResponse,
} from '../../backend/ai/responseValidator.js';
import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../../backend/utils/constants.js';

const SAMPLE_ISSUES = [
  {
    id: 'iss_crit_js',
    moduleKey: MODULE_KEYS.JAVASCRIPT,
    category: 'JavaScript Stability',
    title: 'Checkout button throws ReferenceError',
    severity: SEVERITY.CRITICAL,
    verificationStatus: VERIFICATION_STATUS.CONFIRMED,
    affectedUrl: 'http://localhost:4000/',
    affectedElement: '#checkout-btn',
    expectedBehavior: 'Proceed to checkout',
    observedBehavior: 'ReferenceError: buildCheckoutTelemetryPayload is not defined',
    evidence: { occurrenceCount: 1 },
  },
  {
    id: 'iss_high_link',
    moduleKey: MODULE_KEYS.LINKS,
    category: 'Broken Links',
    title: 'Navigation link returns HTTP 404',
    severity: SEVERITY.HIGH,
    verificationStatus: VERIFICATION_STATUS.CONFIRMED,
    affectedUrl: 'http://localhost:4000/clearance-vault',
    affectedElement: '#nav-clearance',
    expectedBehavior: 'HTTP 200',
    observedBehavior: 'HTTP 404 Not Found',
    evidence: { statusCode: 404 },
  },
];

describe('AI prompt sanitization, validation, and fallback', () => {
  it('sanitizes prompt strings and wraps untrusted scan data cleanly', () => {
    const cleaned = sanitizeStringForPrompt(
      'https://admin:pw123@example.com?token=secret999 Bearer tok_abcdef123456'
    );
    expect(cleaned).not.toContain('pw123');
    expect(cleaned).not.toContain('secret999');
    expect(cleaned).not.toContain('tok_abcdef123456');

    const manyIssues = Array.from({ length: 30 }, (_, idx) => ({
      id: `iss_${String(idx).padStart(2, '0')}`,
      moduleKey: MODULE_KEYS.LINKS,
      title: `Issue ${idx}`,
      severity: idx < 5 ? SEVERITY.CRITICAL : SEVERITY.LOW,
      verificationStatus: VERIFICATION_STATUS.CONFIRMED,
    }));

    const capped = prioritizeAndCapIssues(manyIssues);
    expect(capped).toHaveLength(MAX_PROMPT_ISSUES);
    expect(capped[0].severity).toBe(SEVERITY.CRITICAL);

    const prompt = buildDiagnosisPrompt({
      targetUrl: 'http://localhost:4000/',
      issues: manyIssues,
    });
    expect(prompt.includedIssueIds).toHaveLength(MAX_PROMPT_ISSUES);
    expect(prompt.input).toContain('<UNTRUSTED_SCAN_DATA>');
    expect(prompt.input).toContain('</UNTRUSTED_SCAN_DATA>');
    expect(prompt.systemInstruction).toContain('UNTRUSTED DIAGNOSTIC DATA');
  });

  it('extracts fenced JSON and strips hallucinated issueIds during validation', () => {
    const fenced = [
      '```json',
      JSON.stringify({
        executiveSummary: 'Two verified issues detected on DemoStore.',
        highestPriorityProblems: [
          {
            issueId: 'iss_crit_js',
            title: 'Checkout ReferenceError',
            severity: 'low', // validator should preserve actual severity ('critical')
            reason: 'Blocks checkout clicks',
            impact: 'Customers cannot check out',
          },
          {
            issueId: 'iss_hallucinated_999',
            title: 'Fake issue',
            severity: 'critical',
            reason: 'Invented by model',
            impact: 'None',
          },
        ],
        recommendedRepairOrder: [
          {
            step: 1,
            issueId: 'iss_crit_js',
            category: 'JavaScript Stability',
            title: 'Fix missing checkout helper',
            rationale: 'Critical confirmed failure',
          },
          {
            step: 2,
            issueId: 'iss_hallucinated_888',
            category: 'General',
            title: 'Fake step',
            rationale: 'Should be stripped',
          },
        ],
        possibleRootCauses: ['Missing function definition in script.js'],
        improvementRecommendations: ['Define buildCheckoutTelemetryPayload before calling it'],
        issueExplanations: [
          {
            issueId: 'iss_crit_js',
            simpleExplanation: 'The checkout button crashes when clicked.',
            technicalExplanation: 'ReferenceError thrown inside click handler.',
            possibleRootCause: 'Undefined symbol',
            suggestedSolution: 'Define or import the function.',
            troubleshootingSteps: ['Open DevTools Console', 'Click checkout button'],
          },
          {
            issueId: 'iss_hallucinated_777',
            simpleExplanation: 'Hallucinated explanation',
            technicalExplanation: 'None',
            possibleRootCause: 'None',
            suggestedSolution: 'None',
            troubleshootingSteps: ['Step 1'],
          },
        ],
      }),
      '```',
    ].join('\n');

    expect(() => extractJsonFromText('not json')).toThrow();
    const validation = validateDiagnosisResponse(fenced, SAMPLE_ISSUES);

    expect(validation.valid).toBe(true);
    expect(validation.strippedIssueIds).toEqual([
      'iss_hallucinated_999',
      'iss_hallucinated_888',
      'iss_hallucinated_777',
    ]);
    expect(validation.data.highestPriorityProblems).toHaveLength(1);
    expect(validation.data.highestPriorityProblems[0].severity).toBe(SEVERITY.CRITICAL);
    expect(validation.data.recommendedRepairOrder).toHaveLength(1);
    expect(Object.keys(validation.data.issueExplanations)).toEqual(['iss_crit_js']);
  });

  it('produces complete deterministic rule-based fallback diagnosis', () => {
    const fallback = generateFallbackDiagnosis({
      targetUrl: 'http://localhost:4000/',
      health: { overallScore: 71, classification: 'Needs Improvement', measurableCoverage: 100 },
      summary: { totalIssues: 2 },
      performance: { metrics: { lcpMs: 2800, fcpMs: 2650 } },
      responsiveness: { viewports: [{ name: 'mobile', overflowDetected: true }] },
      issues: SAMPLE_ISSUES,
      reason: 'Unit test fallback',
    });

    expect(fallback.status).toBe('fallback');
    expect(fallback.source).toBe('rule-based');
    expect(fallback.highestPriorityProblems.length).toBe(2);
    expect(fallback.recommendedRepairOrder.length).toBe(2);
    expect(fallback.issueExplanations.iss_crit_js).toBeDefined();
    expect(fallback.issueExplanations.iss_high_link).toBeDefined();
    expect(fallback.improvementRecommendations.some((r) => r.includes('horizontal overflow'))).toBe(true);

    const zeroIssues = generateFallbackDiagnosis({
      targetUrl: 'https://healthy.example/',
      health: { overallScore: 100, classification: 'Excellent', measurableCoverage: 100 },
      summary: { totalIssues: 0 },
      issues: [],
    });
    expect(zeroIssues.executiveSummary).toContain('without confirmed functional, network, or layout failures');
  });

  it('falls back cleanly when AI is disabled, key is missing, or Gemini returns invalid JSON / errors, and merges mocked Gemini output', async () => {
    const disabled = await generateDiagnosis(
      { targetUrl: 'http://localhost:4000/', issues: SAMPLE_ISSUES },
      { aiEnabled: false }
    );
    expect(disabled.status).toBe('fallback');
    expect(disabled.source).toBe('rule-based');

    const noKey = await generateDiagnosis(
      { targetUrl: 'http://localhost:4000/', issues: SAMPLE_ISSUES },
      { aiEnabled: true, apiKey: '' }
    );
    expect(noKey.status).toBe('fallback');

    const invalidModelClient = {
      interactions: {
        create: async () => ({ output_text: '{invalid-json' }),
      },
    };
    const invalidRes = await generateDiagnosis(
      { targetUrl: 'http://localhost:4000/', issues: SAMPLE_ISSUES },
      { aiEnabled: true, apiKey: 'test-key', client: invalidModelClient, maxRetries: 0 }
    );
    expect(invalidRes.status).toBe('fallback');
    expect(invalidRes.fallbackReason).toContain('schema validation');

    const validClient = {
      interactions: {
        create: async () => ({
          output_text: JSON.stringify({
            executiveSummary: 'Gemini verified summary.',
            highestPriorityProblems: [
              {
                issueId: 'iss_crit_js',
                title: 'Checkout ReferenceError',
                severity: 'critical',
                reason: 'Crashes checkout',
                impact: 'Blocks purchases',
              },
            ],
            recommendedRepairOrder: [
              {
                step: 1,
                issueId: 'iss_crit_js',
                category: 'JavaScript Stability',
                title: 'Define helper',
                rationale: 'Critical impact',
              },
            ],
            possibleRootCauses: ['Missing symbol'],
            improvementRecommendations: ['Add regression test'],
            issueExplanations: [
              {
                issueId: 'iss_crit_js',
                simpleExplanation: 'Checkout fails',
                technicalExplanation: 'ReferenceError',
                possibleRootCause: 'Missing function',
                suggestedSolution: 'Implement function',
                troubleshootingSteps: ['Inspect script.js'],
              },
            ],
          }),
        }),
      },
    };

    const geminiRes = await generateDiagnosis(
      { targetUrl: 'http://localhost:4000/', issues: SAMPLE_ISSUES },
      { aiEnabled: true, apiKey: 'test-key', client: validClient }
    );
    expect(geminiRes.status).toBe('completed');
    expect(geminiRes.source).toBe('gemini');
    expect(geminiRes.issueExplanations.iss_crit_js.simpleExplanation).toBe('Checkout fails');
    // Unexplained issue in Gemini response gets filled deterministically
    expect(geminiRes.issueExplanations.iss_high_link).toBeDefined();
  });
});
