import { env } from '../config/environment.js';
import { isAbortError } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';
import { requestStructuredDiagnosis } from './geminiClient.js';
import { buildDiagnosisPrompt } from './prompts.js';
import { buildRuleBasedExplanation, generateFallbackDiagnosis } from './recommendationService.js';
import { validateDiagnosisResponse } from './responseValidator.js';

const logger = createLogger('diagnosisService');

/**
 * Generates an AI-powered (or deterministic rule-based fallback) diagnosis
 * conforming strictly to the FixPilot AI Diagnosis Schema.
 */
export async function generateDiagnosis(
  { targetUrl, health = null, summary = null, performance = null, responsiveness = null, issues = [] } = {},
  options = {}
) {
  const normalizedIssues = Array.isArray(issues) ? issues.filter((i) => i && typeof i.id === 'string') : [];
  const aiEnabled = options.aiEnabled !== undefined ? Boolean(options.aiEnabled) : env.AI_ENABLED;
  const apiKey = options.apiKey !== undefined ? String(options.apiKey || '') : env.GEMINI_API_KEY;
  const hasCustomClient = Boolean(options.client);

  if (!aiEnabled) {
    return generateFallbackDiagnosis({
      targetUrl,
      health,
      summary,
      performance,
      responsiveness,
      issues: normalizedIssues,
      reason: 'AI diagnosis is disabled by configuration (AI_ENABLED=false).',
    });
  }

  if (!hasCustomClient && !apiKey.trim()) {
    return generateFallbackDiagnosis({
      targetUrl,
      health,
      summary,
      performance,
      responsiveness,
      issues: normalizedIssues,
      reason: 'GEMINI_API_KEY is missing or not configured.',
    });
  }

  try {
    const { systemInstruction, input, jsonSchema } = buildDiagnosisPrompt({
      targetUrl,
      health,
      summary,
      performance,
      responsiveness,
      issues: normalizedIssues,
    });

    const response = await requestStructuredDiagnosis({
      systemInstruction,
      input,
      jsonSchema,
      model: options.model || env.GEMINI_MODEL || 'gemini-3.8-flash',
      apiKey,
      timeoutMs: options.timeoutMs ?? env.AI_TIMEOUT_MS,
      maxRetries: options.maxRetries ?? env.AI_MAX_RETRIES,
      signal: options.signal,
      client: options.client,
    });

    const validation = validateDiagnosisResponse(response.rawText, normalizedIssues);
    if (!validation.valid) {
      logger.warn('Gemini response rejected by validator; falling back to rule-based diagnosis', {
        error: validation.error,
        details: validation.details,
      });
      return generateFallbackDiagnosis({
        targetUrl,
        health,
        summary,
        performance,
        responsiveness,
        issues: normalizedIssues,
        reason: `AI response failed schema validation: ${validation.error}`,
      });
    }

    if (validation.strippedIssueIds.length > 0) {
      logger.warn('Stripped ungrounded issue IDs from Gemini response', {
        strippedCount: validation.strippedIssueIds.length,
        strippedIssueIds: validation.strippedIssueIds,
      });
    }

    // Ensure every detected issue has an explanation entry for the UI drawer
    // (covers issues beyond the 20-issue prompt cap or any omitted by the model)
    const completeExplanations = { ...validation.data.issueExplanations };
    for (const issue of normalizedIssues) {
      if (!completeExplanations[issue.id]) {
        completeExplanations[issue.id] = buildRuleBasedExplanation(issue);
      }
    }

    return {
      status: 'completed',
      source: 'gemini',
      model: response.model || env.GEMINI_MODEL || 'gemini-3.8-flash',
      generatedAt: new Date().toISOString(),
      fallbackReason: null,
      executiveSummary: validation.data.executiveSummary,
      highestPriorityProblems: validation.data.highestPriorityProblems,
      recommendedRepairOrder: validation.data.recommendedRepairOrder,
      possibleRootCauses: validation.data.possibleRootCauses,
      improvementRecommendations: validation.data.improvementRecommendations,
      issueExplanations: completeExplanations,
    };
  } catch (err) {
    if (options.signal?.aborted && isAbortError(err)) {
      throw err;
    }

    logger.warn('Gemini diagnosis failed; returning rule-based fallback diagnosis', {
      code: err?.code || null,
      message: err?.message || 'Unknown error',
    });

    return generateFallbackDiagnosis({
      targetUrl,
      health,
      summary,
      performance,
      responsiveness,
      issues: normalizedIssues,
      reason: `Gemini unavailable (${err?.code || 'AI_ERROR'}): ${err?.message || 'request failed'}`,
    });
  }
}
