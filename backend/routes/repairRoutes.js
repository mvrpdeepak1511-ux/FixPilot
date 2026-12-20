import { Router } from 'express';
import {
  downloadScanRepairPatch,
  generateScanRepairs,
  getScanRepairs,
} from '../controllers/repairController.js';
import { validateScanIdParam } from '../middleware/validation.js';

const router = Router();

router.post('/:id/repair', validateScanIdParam, generateScanRepairs);
router.get('/:id/repair', validateScanIdParam, getScanRepairs);
router.get('/:id/repair/download', validateScanIdParam, downloadScanRepairPatch);

export default router;
