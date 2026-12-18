import { Router } from 'express';
import { env } from '../config/environment.js';
import { getManagerStats } from '../services/scanManager.js';
import { MODES } from '../utils/constants.js';

const router = Router();

router.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'fixpilot',
    version: '1.0.0',
    mode: MODES.ANALYZE,
    timestamp: new Date().toISOString(),
    config: {
      aiEnabled: env.AI_ENABLED,
      aiConfigured: Boolean(env.AI_ENABLED && env.GEMINI_API_KEY),
      allowLocalDemo: env.ALLOW_LOCAL_DEMO,
      passiveExternalMode: env.PASSIVE_EXTERNAL_MODE,
      demoStoreUrl: env.ALLOW_LOCAL_DEMO ? env.DEMO_STORE_URL : null,
    },
    queue: getManagerStats(),
  });
});

export default router;
