import { rateLimit } from 'express-rate-limit';
import { LIMITS } from '../config/limits.js';

export const apiRateLimiter = rateLimit({
  windowMs: LIMITS.RATE_LIMIT_WINDOW_MS,
  limit: LIMITS.RATE_LIMIT_MAX_REQUESTS,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: (req) => req.path === '/health',
  handler: (req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many API requests. Please wait a moment and try again.',
      },
    });
  },
});

export const scanCreateRateLimiter = rateLimit({
  windowMs: LIMITS.RATE_LIMIT_WINDOW_MS,
  limit: LIMITS.SCAN_CREATE_RATE_LIMIT_MAX,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      error: {
        code: 'SCAN_RATE_LIMITED',
        message: 'Scan creation rate limit exceeded. Please wait before starting another scan.',
      },
    });
  },
});
