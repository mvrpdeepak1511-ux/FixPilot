import { z } from 'zod';
import { SEVERITY } from '../utils/constants.js';

const SeverityEnum = z.enum([SEVERITY.CRITICAL, SEVERITY.HIGH, SEVERITY.MEDIUM, SEVERITY.LOW]);

export const HighestPriorityProblemSchema = z.object({
  issueId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  severity: SeverityEnum,
  reason: z.string().trim().min(1),
  impact: z.string().trim().min(1),
});

export const RecommendedRepairStepSchema = z.object({
  step: z.number().int().positive().optional(),
  issueId: z.string().trim().nullable().optional(),
  category: z.string().trim().min(1),
  title: z.string().trim().min(1),
  rationale: z.string().trim().min(1),
});

export const IssueExplanationSchema = z.object({
  issueId: z.string().trim().min(1),
  simpleExplanation: z.string().trim().min(1),
  technicalExplanation: z.string().trim().min(1),
  possibleRootCause: z.string().trim().min(1),
  suggestedSolution: z.string().trim().min(1),
  troubleshootingSteps: z.array(z.string().trim().min(1)).min(1).max(8),
});

export const AiDiagnosisPayloadSchema = z.object({
  executiveSummary: z.string().trim().min(1),
  highestPriorityProblems: z.array(HighestPriorityProblemSchema).default([]),
  recommendedRepairOrder: z.array(RecommendedRepairStepSchema).default([]),
  possibleRootCauses: z.array(z.string().trim().min(1)).default([]),
  improvementRecommendations: z.array(z.string().trim().min(1)).default([]),
  issueExplanations: z
    .union([z.array(IssueExplanationSchema), z.record(z.string(), IssueExplanationSchema)])
    .default([]),
});

/**
 * Extracts and parses JSON from a model response string, tolerating optional markdown code fences.
 */
export function extractJsonFromText(rawText) {
  if (typeof rawText !== 'string') {
    throw new Error('Model response is not a string');
  }

  let trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Model response is empty');
  }

  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    trimmed = fenceMatch[1].trim();
  }

  return JSON.parse(trimmed);
}

/**
 * Validates raw Gemini output against Zod schemas and enforces strict issueId grounding
 * so hallucinated issue IDs are stripped before the diagnosis enters any report.
 */
export function validateDiagnosisResponse(rawTextOrObject, validIssues = []) {
  let parsedJson;
  try {
    parsedJson = typeof rawTextOrObject === 'string' ? extractJsonFromText(rawTextOrObject) : rawTextOrObject;
  } catch (err) {
    return {
      valid: false,
      error: `Invalid JSON from Gemini: ${err.message}`,
      details: null,
    };
  }

  const result = AiDiagnosisPayloadSchema.safeParse(parsedJson);
  if (!result.success) {
    return {
      valid: false,
      error: 'Gemini response failed schema validation',
      details: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }

  const validIssueMap = new Map();
  if (Array.isArray(validIssues)) {
    for (const issue of validIssues) {
      if (issue && typeof issue.id === 'string' && issue.id.length > 0) {
        validIssueMap.set(issue.id, issue);
      }
    }
  }

  const strippedIssueIds = new Set();
  const payload = result.data;

  // Ground highestPriorityProblems to real issue IDs and preserve deterministic severity
  const seenPriorityIds = new Set();
  const highestPriorityProblems = [];
  for (const problem of payload.highestPriorityProblems) {
    if (!validIssueMap.has(problem.issueId)) {
      strippedIssueIds.add(problem.issueId);
      continue;
    }
    if (seenPriorityIds.has(problem.issueId)) {
      continue;
    }
    seenPriorityIds.add(problem.issueId);
    const actualIssue = validIssueMap.get(problem.issueId);
    highestPriorityProblems.push({
      issueId: problem.issueId,
      title: problem.title,
      severity: actualIssue.severity || problem.severity,
      reason: problem.reason,
      impact: problem.impact,
    });
  }

  // Ground recommendedRepairOrder: reject steps referencing hallucinated issue IDs
  const recommendedRepairOrder = [];
  for (const stepItem of payload.recommendedRepairOrder) {
    const rawId = typeof stepItem.issueId === 'string' ? stepItem.issueId.trim() : '';
    if (rawId && !validIssueMap.has(rawId)) {
      strippedIssueIds.add(rawId);
      continue;
    }
    recommendedRepairOrder.push({
      step: recommendedRepairOrder.length + 1,
      issueId: rawId || null,
      category: stepItem.category,
      title: stepItem.title,
      rationale: stepItem.rationale,
    });
  }

  // Normalize and ground issueExplanations into a map keyed by issueId
  const issueExplanations = {};
  const explanationEntries = Array.isArray(payload.issueExplanations)
    ? payload.issueExplanations
    : Object.entries(payload.issueExplanations).map(([key, value]) => ({
        ...value,
        issueId: value?.issueId || key,
      }));

  for (const entry of explanationEntries) {
    if (!validIssueMap.has(entry.issueId)) {
      strippedIssueIds.add(entry.issueId);
      continue;
    }
    issueExplanations[entry.issueId] = {
      issueId: entry.issueId,
      simpleExplanation: entry.simpleExplanation,
      technicalExplanation: entry.technicalExplanation,
      possibleRootCause: entry.possibleRootCause,
      suggestedSolution: entry.suggestedSolution,
      troubleshootingSteps: entry.troubleshootingSteps,
    };
  }

  return {
    valid: true,
    strippedIssueIds: Array.from(strippedIssueIds),
    data: {
      executiveSummary: payload.executiveSummary,
      highestPriorityProblems,
      recommendedRepairOrder,
      possibleRootCauses: payload.possibleRootCauses,
      improvementRecommendations: payload.improvementRecommendations,
      issueExplanations,
    },
  };
}
