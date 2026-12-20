import { Router } from 'express';
import {
  applyScanRepoRepairs,
  applyScanRepairs,
  createScanRepoPr,
  downloadScanRepairPatch,
  generateScanRepairs,
  getScanRepairs,
  proposeScanRepoRepairs,
} from '../controllers/repairController.js';
import { requireVerifiedAuth } from '../middleware/auth.js';
import { validateScanIdParam } from '../middleware/validation.js';

const router = Router();

router.post('/:id/repair', requireVerifiedAuth, validateScanIdParam, generateScanRepairs);
router.post('/:id/repair/apply', requireVerifiedAuth, validateScanIdParam, applyScanRepairs);
router.post('/:id/repair/propose', requireVerifiedAuth, validateScanIdParam, proposeScanRepoRepairs);
router.post('/:id/repair/apply-repo', requireVerifiedAuth, validateScanIdParam, applyScanRepoRepairs);
router.post('/:id/repair/pr', requireVerifiedAuth, validateScanIdParam, createScanRepoPr);
router.get('/:id/repair', requireVerifiedAuth, validateScanIdParam, getScanRepairs);
router.get('/:id/repair/download', requireVerifiedAuth, validateScanIdParam, downloadScanRepairPatch);

export default router;
