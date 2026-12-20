import { AppError } from '../middleware/errorHandler.js';
import { applyAndVerifyRepairs, generateRepairPlan } from '../services/repairService.js';
import {
  getReport,
  getScanOrHydrate,
  saveReport,
  verifyScanOwnership,
} from '../services/scanManager.js';
import { SCAN_STATES } from '../utils/constants.js';
import { sanitizeFilename } from '../utils/helpers.js';

export async function generateScanRepairs(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to repair scan.', 403, 'FORBIDDEN');
  }
  if (scan.status === SCAN_STATES.EXPIRED) {
    throw new AppError('Scan has expired and can no longer be repaired.', 410, 'REPORT_EXPIRED');
  }
  if (scan.status !== SCAN_STATES.COMPLETED && scan.status !== SCAN_STATES.PARTIAL) {
    throw new AppError(
      `Auto-repair can only run after scan completion (current status: ${scan.status}).`,
      409,
      'SCAN_NOT_COMPLETE'
    );
  }

  const reportResult = await getReport(scan.scanId);
  if (reportResult.status !== 'ok' || !reportResult.report) {
    throw new AppError('Scan report is unavailable.', 404, 'REPORT_UNAVAILABLE');
  }

  const issueId = typeof req.body?.issueId === 'string' && req.body.issueId.trim()
    ? req.body.issueId.trim()
    : null;

  const repairPlan = await generateRepairPlan({
    report: reportResult.report,
    issueId,
  });

  // Merge single-issue patch into existing repairPlan or replace full plan
  let finalRepairPlan = repairPlan;
  if (issueId && reportResult.report.repairPlan?.patches) {
    const existingPatches = reportResult.report.repairPlan.patches.filter(
      (p) => p.issueId !== issueId
    );
    const mergedPatches = [...repairPlan.patches, ...existingPatches];
    finalRepairPlan = {
      ...repairPlan,
      totalIssuesAddressed: mergedPatches.length,
      patches: mergedPatches,
      combinedDiff: mergedPatches
        .map((p) => `# Issue: ${p.title} (${String(p.severity || '').toUpperCase()} - ${p.issueId})\n${p.unifiedDiff}`)
        .join('\n\n'),
    };
  }

  const updatedReport = {
    ...reportResult.report,
    repairPlan: finalRepairPlan,
  };

  await saveReport(scan.scanId, updatedReport);

  return res.json({
    scanId: scan.scanId,
    repairPlan: finalRepairPlan,
  });
}

export async function getScanRepairs(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to repair plan.', 403, 'FORBIDDEN');
  }

  const reportResult = await getReport(scan.scanId);
  if (reportResult.status !== 'ok' || !reportResult.report) {
    throw new AppError('Scan report is unavailable.', 404, 'REPORT_UNAVAILABLE');
  }

  if (!reportResult.report.repairPlan) {
    throw new AppError('No repair plan generated for this scan yet.', 404, 'REPAIR_NOT_GENERATED');
  }

  return res.json({
    scanId: scan.scanId,
    repairPlan: reportResult.report.repairPlan,
  });
}

export async function downloadScanRepairPatch(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to repair patch.', 403, 'FORBIDDEN');
  }

  const reportResult = await getReport(scan.scanId);
  if (reportResult.status !== 'ok' || !reportResult.report) {
    throw new AppError('Scan report is unavailable.', 404, 'REPORT_UNAVAILABLE');
  }

  const repairPlan =
    reportResult.report.repairPlan ||
    (await generateRepairPlan({ report: reportResult.report }));

  const safeId = sanitizeFilename(scan.scanId);
  if (String(req.query.format).toLowerCase() === 'json') {
    res.setHeader('Content-Disposition', `attachment; filename="fixpilot-repair-${safeId}.json"`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.send(JSON.stringify(repairPlan, null, 2));
  }

  res.setHeader('Content-Disposition', `attachment; filename="fixpilot-repair-${safeId}.patch"`);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.send(repairPlan.combinedDiff || '# No issues required patches.\n');
}


export async function applyScanRepairs(req, res) {
  const scan = await getScanOrHydrate(req.params.id);
  if (!scan) {
    throw new AppError('Scan not found.', 404, 'SCAN_NOT_FOUND');
  }
  if (!verifyScanOwnership(scan, req)) {
    throw new AppError('Unauthorized access to apply repairs.', 403, 'FORBIDDEN');
  }
  if (scan.status === SCAN_STATES.EXPIRED) {
    throw new AppError('Scan has expired and can no longer be repaired.', 410, 'REPORT_EXPIRED');
  }

  const reportResult = await getReport(scan.scanId);
  if (reportResult.status !== 'ok' || !reportResult.report) {
    throw new AppError('Scan report is unavailable.', 404, 'REPORT_UNAVAILABLE');
  }

  const repairPlan =
    reportResult.report.repairPlan ||
    (await generateRepairPlan({ report: reportResult.report }));

  const appliedPlan = await applyAndVerifyRepairs({
    scan,
    report: reportResult.report,
    repairPlan,
  });

  const updatedReport = {
    ...reportResult.report,
    repairPlan: appliedPlan,
  };
  await saveReport(scan.scanId, updatedReport);

  return res.json({
    scanId: scan.scanId,
    repairPlan: appliedPlan,
  });
}
