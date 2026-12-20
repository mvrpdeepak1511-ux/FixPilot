import { env } from '../config/environment.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  buildGithubAuthorizeUrl,
  disconnectGithub,
  exchangeGithubCode,
  getGithubStatus,
  listRepositoryBranches,
  listUserRepositories,
} from '../services/githubService.js';

function getCallbackUrl(req) {
  if (env.GITHUB_CALLBACK_URL) {
    return env.GITHUB_CALLBACK_URL;
  }
  const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
  const host = req.get('host');
  return `${proto}://${host}/api/github/callback`;
}

function appendQuery(urlStr, params) {
  const u = new URL(urlStr, env.FRONTEND_ORIGIN);
  for (const [k, v] of Object.entries(params)) {
    u.searchParams.set(k, v);
  }
  return u.toString();
}

export async function githubStatus(req, res) {
  const status = await getGithubStatus(req.user.id);
  return res.json(status);
}

export async function githubConnect(req, res) {
  const returnTo =
    typeof req.query.returnTo === 'string' && req.query.returnTo.startsWith('http')
      ? req.query.returnTo
      : env.FRONTEND_ORIGIN;

  const url = buildGithubAuthorizeUrl({
    userId: req.user.id,
    returnTo,
    callbackUrl: getCallbackUrl(req),
  });

  if (String(req.query.mode) === 'json') {
    return res.json({ authorizeUrl: url });
  }
  return res.redirect(url);
}

export async function githubCallback(req, res) {
  const fallbackReturn = env.FRONTEND_ORIGIN;

  if (req.query.error) {
    const dest = appendQuery(fallbackReturn, {
      github: 'denied',
      reason: String(req.query.error_description || req.query.error),
    });
    return res.redirect(dest);
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!code || !state) {
    throw new AppError('Missing GitHub OAuth code or state.', 400, 'GITHUB_OAUTH_FAILED');
  }

  const result = await exchangeGithubCode({
    code,
    state,
    callbackUrl: getCallbackUrl(req),
  });

  const dest = appendQuery(result.returnTo || fallbackReturn, {
    github: 'connected',
    ghUser: result.connection.login,
  });
  return res.redirect(dest);
}

export async function githubDisconnect(req, res) {
  const result = await disconnectGithub(req.user.id);
  return res.json(result);
}

export async function githubRepos(req, res) {
  const repos = await listUserRepositories(req.user.id);
  return res.json({ repos });
}

export async function githubBranches(req, res) {
  const { owner, repo } = req.params;
  if (!owner || !repo) {
    throw new AppError('Repository owner and name are required.', 400, 'MISSING_REPO');
  }
  const result = await listRepositoryBranches(req.user.id, owner, repo);
  return res.json(result);
}
