import { z } from 'zod';
import { env } from '../config/environment.js';
import { MODES } from '../utils/constants.js';
import { AppError } from './errorHandler.js';

const createScanSchema = z.object({
  url: z.string().trim().max(2048).optional(),
  authorized: z.boolean().refine((val) => val === true, {
    message: 'You must confirm authorization to scan the target website.',
  }),
  mode: z.enum([MODES.ANALYZE, MODES.REPAIR]).optional().default(MODES.ANALYZE),
  useDemo: z.boolean().optional().default(false),
});

const scanIdSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{4,64}$/, 'Invalid scan ID format.');

const screenshotFilenameSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]+\.png$/i, 'Invalid screenshot filename.')
  .refine((val) => !val.includes('..'), 'Invalid screenshot path.');

const diagnosisRetrySchema = z
  .object({
    force: z.boolean().optional().default(false),
  })
  .optional()
  .default({});

export function validateCreateScan(req, res, next) {
  const parsed = createScanSchema.parse(req.body || {});

  if (parsed.mode === MODES.REPAIR) {
    throw new AppError(
      'Repair Mode is coming in Phase 2. Please use Analyze Mode.',
      400,
      'MODE_NOT_AVAILABLE'
    );
  }

  let resolvedUrl = parsed.url;
  if (parsed.useDemo) {
    if (!env.ALLOW_LOCAL_DEMO) {
      throw new AppError(
        'Local DemoStore scanning is disabled by server configuration.',
        403,
        'DEMO_DISABLED'
      );
    }
    resolvedUrl = resolvedUrl || env.DEMO_STORE_URL;
  }

  if (!resolvedUrl) {
    throw new AppError('A target URL is required.', 400, 'MISSING_URL');
  }

  req.validatedBody = {
    url: resolvedUrl,
    authorized: parsed.authorized,
    mode: parsed.mode,
    useDemo: parsed.useDemo,
  };
  next();
}

export function validateScanIdParam(req, res, next) {
  const scanId = scanIdSchema.parse(req.params.id);
  req.params.id = scanId;
  next();
}

export function validateScreenshotParam(req, res, next) {
  const filename = screenshotFilenameSchema.parse(req.params.filename);
  req.params.filename = filename;
  next();
}

export function validateDiagnosisRetry(req, res, next) {
  req.validatedBody = diagnosisRetrySchema.parse(req.body || {});
  next();
}
