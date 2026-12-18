import { Router } from 'express';
import { retryDiagnosis } from '../controllers/aiController.js';
import {
  validateDiagnosisRetry,
  validateScanIdParam,
} from '../middleware/validation.js';

const router = Router();

router.post('/:id/diagnosis', validateScanIdParam, validateDiagnosisRetry, retryDiagnosis);

export default router;
