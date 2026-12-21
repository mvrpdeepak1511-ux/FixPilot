import { env } from '../config/environment.js';
import { attachAuthUser } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { MODES } from '../utils/constants.js';
import { evaluateTargetPolicy } from '../security/requestPolicy.js';
import { validateTargetUrl } from '../security/urlValidator.js';
import {
  cancelScan,
  createScanRecord,
  enqueueScan,
  getScanOrHydrate,
  getScanSummary,
  listScanSummaries,
  resolveSessionToken,
  subscribe,
  verifyScanOwnership,
} from '../services/scanManager.js';
import { runScan } from '../services/scanOrchestrator.js';

export async function listScans(req, res) {
  const scans = await listScanSummaries(req);
  return res.json({ scans });
}

export async function createScan(req, res) {
  const { url, mode } = req.validatedBody;
  if (mode === MODES.REPAIR) {
    await new Promise((resolve) => attachAuthUser(req, res, resolve));
    if (!req.user) {
      throw new AppError(
        'Sign in with a verified account to use Repair Mode. Guests can use Analyze Mode.',
        401,
        'AUTH_REQUIRED'
      );
    }
    if (!req.user.emailVerified) {
      throw new AppError(
        'Please verify your email address before using Repair Mode.',
        403,
        'EMAIL_NOT_VERIFIED'
      );
    }
  }
  const validated = await validateTargetUrl(url);
  const policy = evaluateTargetPolicy(validated);
  const sessionToken = resolveSessionToken(req);

  const scan = createScanRecord({
    targetUrl: validated.normalizedUrl,
    mode,
    isDemoTarget: policy.isDemoTarget,
    isPassiveExternal: policy.isPassiveExternal,
    sessionToken,
    userId: req.user?.emailVerified ? req.user.id : '',
  });

  const originHeader = req.headers.origin || '';
  const hostHeader = req.get('host') || '';
  const isCrossSiteHttps =
    Boolean(req.secure || req.get('x-forwarded-proto') === 'https') &&
    Boolean(originHeader) &&
    !originHeader.includes(hostHeader);

  res.cookie('fixpilot_session', sessionToken, {
    httpOnly: true,
    sameSite: isCrossSiteHttps ? 'none' : 'lax',
    secure: isCrossSiteHttps || (env.NODE_ENV === 'production' && Boolean(req.secure)),
    path: '/',
  });

  enqueueScan(scan, (queuedScan) => runScan(queuedScan, { policy }));

  return res.status(201).json({
    scanId: scan.scanId,
    sessionToken: scan.sessionToken,
    status: scan.status,
    targetUrl: scan.targetUrl,
    mode: scan.mode,
    isDemoTarget: scan.isDemoTarget,
    isPassiveExternal: scan.isPassiveExternal,
    createdAt: scan.createdAt,
    eventsUrl: `/api/scans/${scan.scanId}/events`,
    reportUrl: `/api/scans/${scan.scanId}/report`,
  });
}

export async function getScanStatus(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to scan.', 403, 'FORBIDDEN');
  }

  return res.json(getScanSummary(scan));
}

export async function streamScanEvents(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to scan events.', 403, 'FORBIDDEN');
  }

  const lastEventId = req.get('Last-Event-ID') || req.query.lastEventId || null;
  subscribe(scan.scanId, req, res, lastEventId);
}

export async function cancelScanById(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to cancel scan.', 403, 'FORBIDDEN');
  }

  const result = cancelScan(scan.scanId, 'Scan cancelled by user.');
  return res.json({
    scanId: scan.scanId,
    status: result.scan.status,
    alreadyTerminal: result.alreadyTerminal,
    message: result.alreadyTerminal
      ? `Scan is already in terminal state (${result.scan.status}).`
      : 'Cancellation requested.',
  });
}
