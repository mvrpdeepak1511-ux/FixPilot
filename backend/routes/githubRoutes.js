import { Router } from 'express';
import {
  githubBranches,
  githubCallback,
  githubConnect,
  githubDisconnect,
  githubRepos,
  githubStatus,
} from '../controllers/githubController.js';
import { requireVerifiedAuth } from '../middleware/auth.js';

const router = Router();

router.get('/status', requireVerifiedAuth, githubStatus);
router.get('/connect', requireVerifiedAuth, githubConnect);
router.get('/callback', githubCallback);
router.post('/disconnect', requireVerifiedAuth, githubDisconnect);
router.get('/repos', requireVerifiedAuth, githubRepos);
router.get('/repos/:owner/:repo/branches', requireVerifiedAuth, githubBranches);

export default router;
