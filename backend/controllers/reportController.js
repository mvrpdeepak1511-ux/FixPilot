import { AppError } from '../middleware/errorHandler.js';
import { serializeReportJson } from '../services/reportService.js';
import {
  getReport,
  getScanOrHydrate,
  verifyScanOwnership,
} from '../services/scanManager.js';
import { getScreenshotPath } from '../services/screenshotService.js';
import { SCAN_STATES } from '../utils/constants.js';
import { sanitizeFilename } from '../utils/helpers.js';

export async function getScanReport(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to scan report.', 403, 'FORBIDDEN');
  }

  const result = await getReport(scan.scanId);
  if (result.status === 'expired') {
    throw new AppError('This scan report has expired and been removed.', 410, 'REPORT_EXPIRED');
  }
  if (result.status !== 'ok' || !result.report) {
    if (scan.status === SCAN_STATES.FAILED || scan.status === SCAN_STATES.CANCELLED) {
      throw new AppError(
        `Report unavailable because scan ended with status ${scan.status}.`,
        409,
        'REPORT_UNAVAILABLE'
      );
    }
    throw new AppError('Scan report is not ready yet.', 409, 'SCAN_IN_PROGRESS');
  }

  if (String(req.query.download).toLowerCase() === 'true') {
    const downloadName = `fixpilot-report-${sanitizeFilename(scan.scanId)}.json`;
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.send(serializeReportJson(result.report));
  }

  return res.json(result.report);
}

export async function getScanScreenshot(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to screenshot.', 403, 'FORBIDDEN');
  }

  if (scan.screenshotsExpired || scan.status === SCAN_STATES.EXPIRED) {
    throw new AppError('Screenshots for this scan have expired.', 410, 'SCREENSHOT_EXPIRED');
  }

  const filePath = await getScreenshotPath(scan.scanId, req.params.filename);
  if (!filePath) {
    throw new AppError('Screenshot not found.', 404, 'SCREENSHOT_NOT_FOUND');
  }

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.sendFile(filePath);
}
