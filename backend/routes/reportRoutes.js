import { Router } from 'express';
import {
  getScanReport,
  getScanScreenshot,
} from '../controllers/reportController.js';
import {
  validateScanIdParam,
  validateScreenshotParam,
} from '../middleware/validation.js';

const router = Router();

router.get('/:id/report', validateScanIdParam, getScanReport);
router.get(
  '/:id/screenshots/:filename',
  validateScanIdParam,
  validateScreenshotParam,
  getScanScreenshot
);

export default router;
