import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './config/environment.js';
import { attachAuthUser } from './middleware/auth.js';
import { corsMiddleware } from './middleware/cors.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { apiRateLimiter } from './middleware/rateLimiter.js';
import aiRoutes from './routes/aiRoutes.js';
import authRoutes from './routes/authRoutes.js';
import githubRoutes from './routes/githubRoutes.js';
import healthRoutes from './routes/healthRoutes.js';
import repairRoutes from './routes/repairRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import scanRoutes from './routes/scanRoutes.js';
import { startCleanupTimer, stopCleanupTimer } from './services/scanManager.js';
import { createLogger } from './utils/logger.js';

const logger = createLogger('Server');

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://cdn.jsdelivr.net'],
          styleSrc: ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', ...env.CORS_ORIGINS],
          connectSrc: ["'self'", 'http://localhost:*', 'http://127.0.0.1:*', ...env.CORS_ORIGINS],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'self'"],
        },
      },
    })
  );

  app.use(corsMiddleware);
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));

  app.use('/api', apiRateLimiter);
  app.use('/api/auth', authRoutes);
  app.use('/api/github', githubRoutes);
  app.use('/api/health', healthRoutes);
  app.use('/api/scans', attachAuthUser);
  app.use('/api/scans', scanRoutes);
  app.use('/api/scans', reportRoutes);
  app.use('/api/scans', aiRoutes);
  app.use('/api/scans', repairRoutes);
  app.use('/api', notFoundHandler);

  app.use(
    express.static(env.FRONTEND_DIR, {
      extensions: ['html'],
      index: 'index.html',
    })
  );

  // Express 5 safe fallback for unmatched non-API routes (never use app.get('*'))
  app.use((req, res) => {
    res.status(404).send('Not Found');
  });

  app.use(errorHandler);

  return app;
}

export function startServer(port = env.PORT, host = env.HOST) {
  const app = createApp();
  startCleanupTimer();

  const server = app.listen(port, host, () => {
    logger.info(`FixPilot server listening on http://${host}:${port}`);
  });

  const shutdown = () => {
    stopCleanupTimer();
    server.close(() => {
      process.exit(0);
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return { app, server };
}

const currentFilePath = path.resolve(fileURLToPath(import.meta.url));
const entryScriptPath = process.argv[1] ? path.resolve(process.argv[1]) : '';

if (entryScriptPath === currentFilePath) {
  startServer();
}
