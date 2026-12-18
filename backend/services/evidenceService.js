import crypto from 'node:crypto';
import path from 'node:path';
import {
  CATEGORY_LABELS,
  SEVERITY,
  VERIFICATION_STATUS,
} from '../utils/constants.js';
import { sanitizeFilename, truncateString } from '../utils/helpers.js';

const SEVERITY_ORDER = Object.freeze({
  [SEVERITY.CRITICAL]: 0,
  [SEVERITY.HIGH]: 1,
  [SEVERITY.MEDIUM]: 2,
  [SEVERITY.LOW]: 3,
});

const VERIFICATION_ORDER = Object.freeze({
  [VERIFICATION_STATUS.CONFIRMED]: 0,
  [VERIFICATION_STATUS.NEEDS_REVIEW]: 1,
  [VERIFICATION_STATUS.UNAVAILABLE]: 2,
});

/**
 * Normalizes a severity string to one of SEVERITY values.
 */
function normalizeSeverity(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized in SEVERITY_ORDER) {
    return normalized;
  }
  return SEVERITY.MEDIUM;
}

/**
 * Normalizes a verificationStatus string to one of VERIFICATION_STATUS values.
 */
function normalizeVerificationStatus(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized in VERIFICATION_ORDER) {
    return normalized;
  }
  return VERIFICATION_STATUS.NEEDS_REVIEW;
}

/**
 * Builds a deterministic issue identifier from a dedupeKey.
 */
export function buildDeterministicIssueId(dedupeKey) {
  const hash = crypto
    .createHash('sha256')
    .update(String(dedupeKey || ''))
    .digest('hex')
    .slice(0, 12);
  return `iss_${hash}`;
}

/**
 * Builds the authenticated screenshot URL for a scan screenshot filename.
 */
export function buildScreenshotUrl(scanId, screenshotFilename, sessionToken) {
  if (!scanId || !screenshotFilename) {
    return null;
  }
  const safeName = sanitizeFilename(path.basename(String(screenshotFilename).trim()));
  if (!safeName) {
    return null;
  }
  const basePath = `/api/scans/${encodeURIComponent(String(scanId))}/screenshots/${encodeURIComponent(safeName)}`;
  if (sessionToken) {
    return `${basePath}?token=${encodeURIComponent(String(sessionToken))}`;
  }
  return basePath;
}

/**
 * Normalizes moduleResults (array or object keyed by moduleKey) into [moduleKey, moduleResult] entries.
 */
export function toModuleEntries(moduleResults) {
  if (!moduleResults) {
    return [];
  }
  if (Array.isArray(moduleResults)) {
    return moduleResults
      .filter((mod) => mod && typeof mod === 'object')
      .map((mod, idx) => [String(mod.moduleKey || `module_${idx}`), mod]);
  }
  if (typeof moduleResults === 'object') {
    return Object.entries(moduleResults)
      .filter(([, mod]) => mod && typeof mod === 'object')
      .map(([key, mod]) => [String(mod.moduleKey || key), mod]);
  }
  return [];
}

function normalizeEvidence(rawEvidence) {
  if (!rawEvidence) {
    return {};
  }
  if (typeof rawEvidence === 'object' && !Array.isArray(rawEvidence)) {
    return { ...rawEvidence };
  }
  return { raw: rawEvidence };
}

function normalizeSingleIssue(rawIssue, fallbackModuleKey, scanId, sessionToken) {
  const issue = rawIssue && typeof rawIssue === 'object' ? rawIssue : {};
  const moduleKey = String(issue.moduleKey || fallbackModuleKey || 'general');
  const category = String(issue.category || CATEGORY_LABELS[moduleKey] || moduleKey);
  const title = truncateString(String(issue.title || 'Detected website issue').trim(), 300);
  const severity = normalizeSeverity(issue.severity);
  const verificationStatus = normalizeVerificationStatus(issue.verificationStatus);
  const affectedUrl = String(issue.affectedUrl || issue.url || '').trim();
  const rawElement = issue.affectedElement ?? issue.selector ?? null;
  const affectedElement = rawElement !== null && rawElement !== undefined && String(rawElement).trim() !== ''
    ? truncateString(String(rawElement).trim(), 300)
    : null;
  const expectedBehavior = String(issue.expectedBehavior || '').trim();
  const observedBehavior = String(
    issue.observedBehavior || issue.description || issue.message || ''
  ).trim();
  const evidence = normalizeEvidence(issue.evidence);

  const rawFilename = issue.screenshotFilename ? String(issue.screenshotFilename).trim() : '';
  const screenshotFilename = rawFilename
    ? sanitizeFilename(path.basename(rawFilename))
    : null;
  const screenshotUrl = buildScreenshotUrl(scanId, screenshotFilename, sessionToken);

  const rawDedupe = issue.dedupeKey ? String(issue.dedupeKey).trim() : '';
  const dedupeKey = rawDedupe || [
    moduleKey,
    affectedUrl,
    affectedElement || '',
    title.toLowerCase(),
  ].join('::');

  const id = issue.id && String(issue.id).trim()
    ? String(issue.id).trim()
    : buildDeterministicIssueId(dedupeKey);

  const rawCount = Number(issue.occurrenceCount ?? evidence.occurrenceCount ?? 1);
  const occurrenceCount = Number.isFinite(rawCount) && rawCount >= 1 ? Math.floor(rawCount) : 1;

  return {
    id,
    moduleKey,
    category,
    title,
    severity,
    verificationStatus,
    affectedUrl,
    affectedElement,
    expectedBehavior,
    observedBehavior,
    evidence,
    screenshotFilename,
    screenshotUrl,
    dedupeKey,
    occurrenceCount,
  };
}

function mergeIssues(existing, incoming) {
  const mergedCount = existing.occurrenceCount + incoming.occurrenceCount;

  // Prefer higher severity and stronger verification status when merging duplicates.
  const severity =
    SEVERITY_ORDER[incoming.severity] < SEVERITY_ORDER[existing.severity]
      ? incoming.severity
      : existing.severity;

  const verificationStatus =
    VERIFICATION_ORDER[incoming.verificationStatus] < VERIFICATION_ORDER[existing.verificationStatus]
      ? incoming.verificationStatus
      : existing.verificationStatus;

  const mergedEvidence = {
    ...incoming.evidence,
    ...existing.evidence,
    occurrenceCount: mergedCount,
  };

  const screenshotFilename = existing.screenshotFilename || incoming.screenshotFilename;
  const screenshotUrl = existing.screenshotUrl || incoming.screenshotUrl;

  return {
    ...existing,
    severity,
    verificationStatus,
    affectedUrl: existing.affectedUrl || incoming.affectedUrl,
    affectedElement: existing.affectedElement || incoming.affectedElement,
    expectedBehavior: existing.expectedBehavior || incoming.expectedBehavior,
    observedBehavior: existing.observedBehavior || incoming.observedBehavior,
    evidence: mergedEvidence,
    screenshotFilename,
    screenshotUrl,
    occurrenceCount: mergedCount,
  };
}

/**
 * Compares two normalized issues deterministically:
 * 1) severity (critical > high > medium > low)
 * 2) verificationStatus (confirmed > needs_review > unavailable)
 * 3) moduleKey, title, dedupeKey, id (lexicographical tie-breakers)
 */
export function compareIssuesDeterministically(a, b) {
  const sevDiff =
    (SEVERITY_ORDER[a.severity] ?? 99) - (SEVERITY_ORDER[b.severity] ?? 99);
  if (sevDiff !== 0) return sevDiff;

  const verDiff =
    (VERIFICATION_ORDER[a.verificationStatus] ?? 99) -
    (VERIFICATION_ORDER[b.verificationStatus] ?? 99);
  if (verDiff !== 0) return verDiff;

  const modDiff = String(a.moduleKey).localeCompare(String(b.moduleKey));
  if (modDiff !== 0) return modDiff;

  const titleDiff = String(a.title).localeCompare(String(b.title));
  if (titleDiff !== 0) return titleDiff;

  const keyDiff = String(a.dedupeKey).localeCompare(String(b.dedupeKey));
  if (keyDiff !== 0) return keyDiff;

  return String(a.id).localeCompare(String(b.id));
}

/**
 * Collects issues across all testing modules, normalizes fields, deduplicates by
 * dedupeKey (merging occurrenceCount), attaches authenticated screenshot URLs,
 * and sorts deterministically.
 */
export function normalizeAndDeduplicateIssues(moduleResults, scanId, sessionToken) {
  const entries = toModuleEntries(moduleResults);
  const byDedupeKey = new Map();

  for (const [moduleKey, mod] of entries) {
    const rawIssues = Array.isArray(mod?.issues) ? mod.issues : [];
    for (const rawIssue of rawIssues) {
      const normalized = normalizeSingleIssue(rawIssue, moduleKey, scanId, sessionToken);
      const existing = byDedupeKey.get(normalized.dedupeKey);
      if (existing) {
        byDedupeKey.set(normalized.dedupeKey, mergeIssues(existing, normalized));
      } else {
        byDedupeKey.set(normalized.dedupeKey, normalized);
      }
    }
  }

  return Array.from(byDedupeKey.values()).sort(compareIssuesDeterministically);
}
