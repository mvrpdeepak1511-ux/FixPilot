import { Router } from 'express';
import {
  cancelScanById,
  createScan,
  getScanStatus,
  listScans,
  streamScanEvents,
} from '../controllers/scanController.js';
import { scanCreateRateLimiter } from '../middleware/rateLimiter.js';
import {
  validateCreateScan,
  validateScanIdParam,
} from '../middleware/validation.js';

const router = Router();

router.get('/', listScans);
router.post('/', scanCreateRateLimiter, validateCreateScan, createScan);
router.get('/:id', validateScanIdParam, getScanStatus);
router.get('/:id/events', validateScanIdParam, streamScanEvents);
router.post('/:id/cancel', validateScanIdParam, cancelScanById);

export default router;
