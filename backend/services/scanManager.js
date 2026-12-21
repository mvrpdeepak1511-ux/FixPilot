import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/environment.js';
import { LIMITS } from '../config/limits.js';
import { SCAN_STAGES, SCAN_STATES, TERMINAL_STATES } from '../utils/constants.js';
import {
  clamp,
  generateId,
  generateSessionToken,
  sanitizeFilename,
} from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';
import {
  getFirestoreDoc,
  isFirestoreConfigured,
  listFirestoreCollection,
  setFirestoreDoc,
} from './firestoreService.js';
import { deleteScanScreenshots, cleanupExpiredScreenshots } from './screenshotService.js';

const logger = createLogger('ScanManager');

const MAX_BUFFERED_EVENTS = 500;
const SSE_HEARTBEAT_MS = 15000;

const scans = new Map();
const activeScanIds = new Set();
const queuedEntries = [];
let cleanupTimer = null;

/**
 * Parses a raw Cookie header into a key/value map.
 * @param {string | undefined} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) {
    return cookies;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

/**
 * Extracts ownership token from fixpilot_session cookie, X-FixPilot-Token header, or ?token= query param.
 * @param {import('express').Request} req
 * @returns {string}
 */
export function extractRequestToken(req) {
  const cookies = parseCookies(req?.headers?.cookie);
  const cookieToken = cookies.fixpilot_session;
  const headerToken = typeof req?.get === 'function' ? req.get('X-FixPilot-Token') : req?.headers?.['x-fixpilot-token'];
  const queryToken = req?.query?.token;

  const candidates = [headerToken, queryToken, cookieToken];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
}

/**
 * Constant-time comparison of request token against scan.sessionToken.
 * Checks cookie, header, and query param so any matching credential authorizes access.
 * @param {object} scan
 * @param {import('express').Request} req
 * @returns {boolean}
 */
export function verifyScanOwnership(scan, req) {
  if (!scan || !req) {
    return false;
  }

  if (scan.userId && req.user?.emailVerified && scan.userId === req.user.id) {
    return true;
  }

  if (scan.isPersistedArchive && !scan.sessionToken && !scan.userId) {
    return true;
  }

  if (!scan.sessionToken) {
    return false;
  }

  const cookies = parseCookies(req.headers?.cookie);
  const candidates = [
    cookies.fixpilot_session,
    typeof req.get === 'function' ? req.get('X-FixPilot-Token') : req.headers?.['x-fixpilot-token'],
    typeof req.query?.token === 'string' ? req.query.token : '',
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);

  const expectedBuf = Buffer.from(scan.sessionToken, 'utf8');
  for (const candidate of candidates) {
    const actualBuf = Buffer.from(candidate, 'utf8');
    if (actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

/**
 * Reuses an existing valid fixpilot_session cookie if sent, or creates a fresh session token.
 * @param {import('express').Request} req
 * @returns {string}
 */
export function resolveSessionToken(req) {
  const cookies = parseCookies(req?.headers?.cookie);
  const existing = cookies.fixpilot_session;
  if (typeof existing === 'string' && /^[a-f0-9]{32,128}$/i.test(existing.trim())) {
    return existing.trim();
  }
  return generateSessionToken();
}

function createInitialStages() {
  return SCAN_STAGES.map((stage) => ({
    key: stage.key,
    label: stage.label,
    weight: stage.weight,
    status: 'pending',
    startedAt: null,
    completedAt: null,
  }));
}

export function createScanRecord({
  targetUrl,
  mode = 'analyze',
  isDemoTarget = false,
  isPassiveExternal = true,
  sessionToken,
  userId = '',
}) {
  const scanId = generateId('scan');
  const nowIso = new Date().toISOString();

  const scan = {
    scanId,
    userId: String(userId || ''),
    sessionToken: sessionToken || generateSessionToken(),
    targetUrl,
    mode,
    status: SCAN_STATES.QUEUED,
    isDemoTarget,
    isPassiveExternal,
    currentStage: null,
    currentStageLabel: 'Queued',
    currentModule: null,
    progressPercent: 0,
    totalChecks: 0,
    completedChecks: 0,
    remainingChecks: 0,
    issuesCount: 0,
    stages: createInitialStages(),
    createdAt: nowIso,
    startedAt: null,
    completedAt: null,
    createdAtMs: Date.now(),
    completedAtMs: null,
    error: null,
    screenshotsExpired: false,
    report: null,
    moduleResults: {},
    issues: [],
    health: null,
    abortController: new AbortController(),
    cancelReason: null,
    events: [],
    eventSeq: 0,
    subscribers: new Set(),
  };

  scans.set(scanId, scan);
  return scan;
}

export function getScan(scanId) {
  return scans.get(scanId) || null;
}

export async function getScanOrHydrate(scanId) {
  const existing = scans.get(scanId);
  if (existing) {
    return existing;
  }
  return hydratePersistedScan(scanId);
}

export async function hydratePersistedScan(scanId) {
  if (!scanId) return null;
  const existing = scans.get(scanId);
  if (existing) return existing;

  let report = null;
  let ownerUserId = '';
  try {
    const filePath = getReportFilePath(scanId);
    const raw = await fs.readFile(filePath, 'utf8');
    report = JSON.parse(raw);
  } catch {
    if (isFirestoreConfigured()) {
      try {
        const indexDoc = await getFirestoreDoc('fixpilot_scan_index', scanId);
        if (indexDoc?.userId) {
          const cloudDoc = await getFirestoreDoc(`fixpilot_users/${indexDoc.userId}/scans`, scanId);
          if (cloudDoc?.reportJson) {
            report = JSON.parse(cloudDoc.reportJson);
            ownerUserId = String(indexDoc.userId);
          }
        }
      } catch {
        report = null;
      }
    }
  }

  try {
    if (!report || typeof report !== 'object') {
      return null;
    }

    const resolvedId = String(report.scanId || scanId);
    let screenshotsExist = false;
    try {
      const shotDir = path.join(env.SCREENSHOTS_DIR, sanitizeFilename(resolvedId));
      const stat = await fs.stat(shotDir);
      screenshotsExist = stat.isDirectory();
    } catch {
      screenshotsExist = false;
    }

    const createdAt = report.createdAt || report.completedAt || new Date().toISOString();
    const completedAt = report.completedAt || createdAt;
    const scan = {
      scanId: resolvedId,
      userId: ownerUserId,
      sessionToken: '',
      isPersistedArchive: true,
      targetUrl: report.targetUrl || '',
      mode: report.mode || 'analyze',
      status: String(report.status || SCAN_STATES.COMPLETED).toUpperCase(),
      isDemoTarget: Boolean(report.isDemoTarget),
      isPassiveExternal: Boolean(report.isPassiveExternal),
      currentStage: null,
      currentStageLabel: 'Completed',
      currentModule: null,
      progressPercent: 100,
      totalChecks: Number(report.summary?.totalChecks || 0),
      completedChecks: Number(report.summary?.totalChecks || 0),
      remainingChecks: 0,
      issuesCount: Array.isArray(report.issues) ? report.issues.length : Number(report.summary?.totalIssues || 0),
      stages: createInitialStages().map((s) => ({ ...s, status: 'completed' })),
      createdAt,
      startedAt: report.startedAt || createdAt,
      completedAt,
      createdAtMs: Date.parse(createdAt) || Date.now(),
      completedAtMs: Date.parse(completedAt) || Date.now(),
      error: null,
      screenshotsExpired: !screenshotsExist && Array.isArray(report.screenshots) && report.screenshots.length > 0,
      report,
      moduleResults: report.moduleResults || {},
      issues: Array.isArray(report.issues) ? report.issues : [],
      health: report.health || null,
      abortController: new AbortController(),
      cancelReason: null,
      events: [],
      eventSeq: 0,
      subscribers: new Set(),
    };

    scans.set(resolvedId, scan);
    return scan;
  } catch {
    return null;
  }
}

function buildListSummaryFromScan(scan) {
  const report = scan.report;
  const summary = report?.summary || {};
  const health = report?.health || scan.health || {};
  return {
    scanId: scan.scanId,
    targetUrl: scan.targetUrl || report?.targetUrl || '',
    status: scan.status,
    mode: scan.mode || 'analyze',
    createdAt: scan.createdAt,
    completedAt: scan.completedAt || null,
    overallScore: summary.healthScore ?? health.overallScore ?? null,
    classification: summary.classification || health.classification || 'Insufficient Data',
    insufficientData: Boolean(summary.insufficientData ?? health.insufficientData ?? true),
    totalIssues: Number(summary.totalIssues ?? scan.issuesCount ?? 0),
    criticalIssues: Number(summary.criticalIssues ?? 0),
    failedRequests: Number(summary.failedRequests ?? 0),
    pageLoadTimeMs: summary.pageLoadTimeMs ?? null,
    isDemoTarget: Boolean(scan.isDemoTarget),
    isPassiveExternal: Boolean(scan.isPassiveExternal),
    hasReport: Boolean(report),
  };
}

function buildListSummaryFromReport(report) {
  const summary = report?.summary || {};
  const health = report?.health || {};
  return {
    scanId: String(report.scanId || ''),
    targetUrl: String(report.targetUrl || ''),
    status: String(report.status || SCAN_STATES.COMPLETED).toUpperCase(),
    mode: String(report.mode || 'analyze'),
    createdAt: report.createdAt || report.completedAt || new Date().toISOString(),
    completedAt: report.completedAt || null,
    overallScore: summary.healthScore ?? health.overallScore ?? null,
    classification: summary.classification || health.classification || 'Insufficient Data',
    insufficientData: Boolean(summary.insufficientData ?? health.insufficientData ?? true),
    totalIssues: Number(summary.totalIssues ?? (Array.isArray(report.issues) ? report.issues.length : 0)),
    criticalIssues: Number(summary.criticalIssues ?? 0),
    failedRequests: Number(summary.failedRequests ?? 0),
    pageLoadTimeMs: summary.pageLoadTimeMs ?? null,
    isDemoTarget: Boolean(report.isDemoTarget),
    isPassiveExternal: Boolean(report.isPassiveExternal),
    hasReport: true,
  };
}

export async function listScanSummaries(req) {
  const byId = new Map();

  for (const scan of scans.values()) {
    if (scan.status === SCAN_STATES.EXPIRED) continue;
    if (!verifyScanOwnership(scan, req)) continue;
    byId.set(scan.scanId, buildListSummaryFromScan(scan));
  }

  try {
    await fs.mkdir(env.REPORTS_DIR, { recursive: true });
    const entries = await fs.readdir(env.REPORTS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const scanIdFromName = entry.name.slice(0, -5);
      const existingInMemory = scans.get(scanIdFromName);
      if (existingInMemory && !verifyScanOwnership(existingInMemory, req)) {
        continue;
      }
      if (byId.has(scanIdFromName)) continue;

      try {
        const raw = await fs.readFile(path.join(env.REPORTS_DIR, entry.name), 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.scanId) continue;
        const memMatch = scans.get(parsed.scanId);
        if (memMatch && !verifyScanOwnership(memMatch, req)) {
          continue;
        }
        if (!byId.has(parsed.scanId)) {
          byId.set(parsed.scanId, buildListSummaryFromReport(parsed));
        }
      } catch {
        // Ignore malformed or transient report file
      }
    }
  } catch {
    // Ignore directory read error
  }

  if (req?.user?.emailVerified && isFirestoreConfigured()) {
    try {
      const cloudDocs = await listFirestoreCollection(`fixpilot_users/${req.user.id}/scans`, { pageSize: 30 });
      for (const doc of cloudDocs) {
        if (doc?.scanId && !byId.has(doc.scanId)) {
          const { reportJson: _omit, userId: _omitUid, ...summary } = doc;
          byId.set(doc.scanId, summary);
        }
      }
    } catch {
      // Fall back silently to local scan summaries
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const tA = Date.parse(a.createdAt || '') || 0;
    const tB = Date.parse(b.createdAt || '') || 0;
    return tB - tA;
  });
}

export function getElapsedMs(scan) {
  const startMs = scan.startedAt ? Date.parse(scan.startedAt) : scan.createdAtMs;
  const endMs = scan.completedAtMs || Date.now();
  return Math.max(0, endMs - startMs);
}

export function recomputeProgressPercent(scan) {
  if (scan.status === SCAN_STATES.COMPLETED || scan.status === SCAN_STATES.PARTIAL) {
    scan.progressPercent = 100;
    return 100;
  }

  let completedWeight = 0;
  let totalWeight = 0;
  for (const stage of scan.stages) {
    totalWeight += stage.weight;
    if (stage.status === 'completed' || stage.status === 'skipped' || stage.status === 'failed') {
      completedWeight += stage.weight;
    } else if (stage.status === 'running') {
      completedWeight += stage.weight * 0.35;
    }
  }

  const pct = totalWeight > 0 ? Math.round((completedWeight / totalWeight) * 100) : 0;
  scan.progressPercent = clamp(pct, 0, 99);
  return scan.progressPercent;
}

export function updateStageStatus(scan, stageKey, status, extra = {}) {
  const stage = scan.stages.find((s) => s.key === stageKey);
  const nowIso = new Date().toISOString();

  if (stage) {
    stage.status = status;
    if (status === 'running' && !stage.startedAt) {
      stage.startedAt = nowIso;
    }
    if (status === 'completed' || status === 'skipped' || status === 'failed') {
      stage.completedAt = nowIso;
    }
  }

  if (status === 'running') {
    scan.currentStage = stageKey;
    scan.currentStageLabel = extra.label || stage?.label || stageKey;
    if (extra.moduleKey !== undefined) {
      scan.currentModule = extra.moduleKey;
    }
  }

  recomputeProgressPercent(scan);
  return stage;
}

export function getScanSummary(scan) {
  if (!scan) return null;

  return {
    scanId: scan.scanId,
    status: scan.status,
    targetUrl: scan.targetUrl,
    mode: scan.mode,
    isDemoTarget: scan.isDemoTarget,
    isPassiveExternal: scan.isPassiveExternal,
    currentStage: scan.currentStage,
    currentStageLabel: scan.currentStageLabel,
    currentModule: scan.currentModule,
    progressPercent: scan.progressPercent,
    totalChecks: scan.totalChecks,
    completedChecks: scan.completedChecks,
    remainingChecks: scan.remainingChecks,
    issuesCount: scan.issuesCount,
    stages: scan.stages.map((s) => ({
      key: s.key,
      label: s.label,
      weight: s.weight,
      status: s.status,
    })),
    createdAt: scan.createdAt,
    startedAt: scan.startedAt,
    completedAt: scan.completedAt,
    elapsedMs: getElapsedMs(scan),
    error: scan.error,
    screenshotsExpired: scan.screenshotsExpired,
    queuePosition: getQueuePosition(scan.scanId),
  };
}

function getQueuePosition(scanId) {
  const idx = queuedEntries.findIndex((entry) => entry.scan.scanId === scanId);
  return idx >= 0 ? idx + 1 : 0;
}

function formatSseFrame(id, eventName, data) {
  return `id: ${id}\nevent: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function emitEvent(scanId, eventName, data) {
  const scan = scans.get(scanId);
  if (!scan) return null;

  scan.eventSeq += 1;
  const entry = {
    id: scan.eventSeq,
    event: eventName,
    data,
    timestamp: new Date().toISOString(),
  };

  scan.events.push(entry);
  if (scan.events.length > MAX_BUFFERED_EVENTS) {
    scan.events.shift();
  }

  const frame = formatSseFrame(entry.id, entry.event, entry.data);
  for (const subscriber of scan.subscribers) {
    try {
      if (!subscriber.writableEnded) {
        subscriber.write(frame);
      }
    } catch {
      scan.subscribers.delete(subscriber);
    }
  }

  return entry;
}

export function subscribe(scanId, req, res, lastEventIdRaw = null) {
  const scan = scans.get(scanId);
  if (!scan) return false;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  scan.subscribers.add(res);

  // Send immediate snapshot
  const snapshotFrame = formatSseFrame(scan.eventSeq, 'scan:snapshot', getScanSummary(scan));
  res.write(snapshotFrame);

  // Replay buffered events (either after Last-Event-ID or all missed events from start)
  const lastEventId = Number.parseInt(String(lastEventIdRaw ?? ''), 10);
  const eventsToReplay =
    Number.isFinite(lastEventId) && lastEventId > 0
      ? scan.events.filter((e) => e.id > lastEventId)
      : scan.events;

  for (const ev of eventsToReplay) {
    res.write(formatSseFrame(ev.id, ev.event, ev.data));
  }

  const heartbeat = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(heartbeat);
      return;
    }
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(heartbeat);
      scan.subscribers.delete(res);
    }
  }, SSE_HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  const cleanup = () => {
    clearInterval(heartbeat);
    scan.subscribers.delete(res);
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
  return true;
}

function pumpQueue() {
  while (activeScanIds.size < LIMITS.MAX_CONCURRENT_SCANS && queuedEntries.length > 0) {
    const next = queuedEntries.shift();
    if (!next) break;
    const { scan, runner } = next;

    if (scan.status === SCAN_STATES.CANCELLED || scan.abortController.signal.aborted) {
      continue;
    }

    activeScanIds.add(scan.scanId);
    Promise.resolve()
      .then(() => runner(scan))
      .catch((err) => {
        logger.error('Scan runner failed unexpectedly', {
          scanId: scan.scanId,
          error: err?.message,
        });
      })
      .finally(() => {
        activeScanIds.delete(scan.scanId);
        pumpQueue();
      });
  }
}

export function enqueueScan(scan, runner) {
  queuedEntries.push({ scan, runner });
  pumpQueue();
}

export function cancelScan(scanId, reason = 'Cancelled by user') {
  const scan = scans.get(scanId);
  if (!scan) return { found: false };

  if (TERMINAL_STATES.has(scan.status)) {
    return { found: true, alreadyTerminal: true, scan };
  }

  scan.cancelReason = reason;
  scan.abortController.abort(new Error(reason));

  // If still queued and not yet started, remove from queue and finalize immediately
  const queueIdx = queuedEntries.findIndex((entry) => entry.scan.scanId === scanId);
  if (queueIdx >= 0 && !activeScanIds.has(scanId)) {
    queuedEntries.splice(queueIdx, 1);
    scan.status = SCAN_STATES.CANCELLED;
    scan.completedAt = new Date().toISOString();
    scan.completedAtMs = Date.now();
    scan.currentStageLabel = 'Cancelled';
    emitEvent(scanId, 'scan:cancelled', {
      scanId,
      status: SCAN_STATES.CANCELLED,
      progressPercent: scan.progressPercent,
      message: reason,
      elapsedMs: getElapsedMs(scan),
    });
  }

  return { found: true, alreadyTerminal: false, scan };
}

function getReportFilePath(scanId) {
  const safeId = sanitizeFilename(scanId);
  return path.join(env.REPORTS_DIR, `${safeId}.json`);
}

export async function saveReport(scanId, report) {
  const scan = scans.get(scanId);
  if (scan) {
    scan.report = report;
  }

  await fs.mkdir(env.REPORTS_DIR, { recursive: true });
  const filePath = getReportFilePath(scanId);
  await fs.writeFile(filePath, JSON.stringify(report, null, 2), 'utf8');

  if (scan?.userId && isFirestoreConfigured()) {
    try {
      const summary = buildListSummaryFromReport(report);
      await Promise.all([
        setFirestoreDoc(`fixpilot_users/${scan.userId}/scans`, scanId, {
          ...summary,
          userId: scan.userId,
          reportJson: JSON.stringify(report),
        }),
        setFirestoreDoc('fixpilot_scan_index', scanId, {
          scanId,
          userId: scan.userId,
          updatedAt: new Date().toISOString(),
        }),
      ]);
    } catch (err) {
      logger.warn(`Failed to persist scan ${scanId} to Firestore: ${err.message}`);
    }
  }

  return filePath;
}

export async function getReport(scanId) {
  const scan = scans.get(scanId);
  if (!scan) {
    return { status: 'not_found', report: null };
  }

  if (scan.status === SCAN_STATES.EXPIRED) {
    return { status: 'expired', report: null };
  }

  if (scan.report) {
    return { status: 'ok', report: scan.report };
  }

  try {
    const raw = await fs.readFile(getReportFilePath(scanId), 'utf8');
    const parsed = JSON.parse(raw);
    scan.report = parsed;
    return { status: 'ok', report: parsed };
  } catch {
    return { status: 'not_ready', report: null };
  }
}

export async function runCleanupCycle() {
  const now = Date.now();

  for (const [scanId, scan] of scans.entries()) {
    if (!TERMINAL_STATES.has(scan.status)) continue;
    const referenceMs = scan.completedAtMs || scan.createdAtMs;
    const ageMs = now - referenceMs;

    if (!scan.screenshotsExpired && ageMs > LIMITS.SCREENSHOT_RETENTION_MS) {
      await deleteScanScreenshots(scanId);
      scan.screenshotsExpired = true;
    }

    if (scan.status !== SCAN_STATES.EXPIRED && ageMs > LIMITS.REPORT_RETENTION_MS) {
      scan.status = SCAN_STATES.EXPIRED;
      scan.report = null;
      scan.events = [];
      try {
        await fs.rm(getReportFilePath(scanId), { force: true });
      } catch {
        // Ignore missing file
      }
    }
  }

  await cleanupExpiredScreenshots(LIMITS.SCREENSHOT_RETENTION_MS);

  // Also clean up old report files on disk
  try {
    await fs.mkdir(env.REPORTS_DIR, { recursive: true });
    const files = await fs.readdir(env.REPORTS_DIR, { withFileTypes: true });
    const cutoff = now - LIMITS.REPORT_RETENTION_MS;
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      const fullPath = path.join(env.REPORTS_DIR, file.name);
      try {
        const stat = await fs.stat(fullPath);
        if (stat.mtimeMs < cutoff) {
          await fs.rm(fullPath, { force: true });
        }
      } catch {
        // Ignore transient stat error
      }
    }
  } catch {
    // Ignore directory read error
  }
}

export function startCleanupTimer() {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    runCleanupCycle().catch((err) => {
      logger.warn('Cleanup cycle failed', { error: err?.message });
    });
  }, LIMITS.CLEANUP_INTERVAL_MS);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }
}

export function stopCleanupTimer() {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}

export function getManagerStats() {
  return {
    totalScans: scans.size,
    activeScans: activeScanIds.size,
    queuedScans: queuedEntries.length,
    maxConcurrentScans: LIMITS.MAX_CONCURRENT_SCANS,
  };
}

export function resetManagerForTests() {
  for (const scan of scans.values()) {
    try {
      scan.abortController.abort(new Error('Reset'));
    } catch {
      // ignore
    }
    for (const res of scan.subscribers) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    scan.subscribers.clear();
  }
  scans.clear();
  activeScanIds.clear();
  queuedEntries.length = 0;
  stopCleanupTimer();
}
