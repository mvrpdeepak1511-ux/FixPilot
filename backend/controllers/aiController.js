import { generateDiagnosis } from '../ai/diagnosisService.js';
import { AppError } from '../middleware/errorHandler.js';
import { buildReport } from '../services/reportService.js';
import {
  getReport,
  getScanOrHydrate,
  saveReport,
  verifyScanOwnership,
} from '../services/scanManager.js';
import { SCAN_STATES } from '../utils/constants.js';

export async function retryDiagnosis(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to retry diagnosis.', 403, 'FORBIDDEN');
  }

  if (scan.status === SCAN_STATES.EXPIRED) {
    throw new AppError('Scan has expired and can no longer be updated.', 410, 'REPORT_EXPIRED');
  }

  if (scan.status !== SCAN_STATES.COMPLETED && scan.status !== SCAN_STATES.PARTIAL) {
    throw new AppError(
      `AI diagnosis can only be retried after scan completion (current status: ${scan.status}).`,
      409,
      'SCAN_NOT_COMPLETE'
    );
  }

  const reportResult = await getReport(scan.scanId);
  if (reportResult.status !== 'ok' || !reportResult.report) {
    throw new AppError('Scan report is unavailable.', 404, 'REPORT_UNAVAILABLE');
  }

  const existingReport = reportResult.report;
  const aiDiagnosis = await generateDiagnosis({
    targetUrl: existingReport.targetUrl,
    health: existingReport.health,
    summary: existingReport.summary,
    performance: existingReport.performance,
    responsiveness: existingReport.responsiveness,
    issues: existingReport.issues,
  });

  const updatedReport = buildReport({
    scan,
    moduleResults: existingReport.moduleResults,
    issues: existingReport.issues,
    health: existingReport.health,
    aiDiagnosis,
  });

  await saveReport(scan.scanId, updatedReport);

  return res.json({
    scanId: scan.scanId,
    aiDiagnosis: updatedReport.aiDiagnosis,
    report: updatedReport,
  });
}
