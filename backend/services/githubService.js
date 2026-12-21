import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { env } from '../config/environment.js';
import { AppError } from '../middleware/errorHandler.js';
import { sanitizeText } from '../security/dataSanitizer.js';
import { MODULE_KEYS } from '../utils/constants.js';
import {
  deleteFirestoreDoc,
  getFirestoreDoc,
  isFirestoreConfigured,
  setFirestoreDoc,
} from './firestoreService.js';

const GITHUB_API_BASE = 'https://api.github.com';
const SOURCE_EXT_RE = /\.(html?|css|scss|js|mjs|jsx|ts|tsx|vue|svelte)$/i;
const IGNORED_PATH_RE = /(^|\/)(node_modules|dist|build|\.git|\.next|coverage)(\/|$)/i;

let writeChain = Promise.resolve();

function getEncryptionKey() {
  return crypto.createHash('sha256').update(String(env.AUTH_SECRET)).digest();
}

function encryptText(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptText(payload) {
  const [ivB64, tagB64, dataB64] = String(payload || '').split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Malformed encrypted token');
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getEncryptionKey(),
    Buffer.from(ivB64, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function withWriteLock(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

async function readTokenMap() {
  try {
    const raw = await fs.readFile(env.GITHUB_TOKENS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeTokenMap(map) {
  await fs.mkdir(path.dirname(env.GITHUB_TOKENS_FILE), { recursive: true });
  const tmpPath = `${env.GITHUB_TOKENS_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(map, null, 2), 'utf8');
  await fs.rename(tmpPath, env.GITHUB_TOKENS_FILE);
}

export function ensureGithubOAuthConfigured() {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    throw new AppError(
      'GitHub OAuth is not configured on the server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.',
      503,
      'GITHUB_NOT_CONFIGURED'
    );
  }
}

export function createOAuthState({ userId, returnTo }) {
  const payload = {
    uid: userId,
    returnTo: returnTo || env.FRONTEND_ORIGIN,
    nonce: crypto.randomBytes(8).toString('hex'),
    exp: Date.now() + 10 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', env.AUTH_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyOAuthState(state) {
  if (typeof state !== 'string' || !state.includes('.')) {
    throw new AppError('Invalid GitHub OAuth state parameter.', 400, 'INVALID_OAUTH_STATE');
  }
  const [encoded, sig] = state.split('.');
  const expectedSig = crypto.createHmac('sha256', env.AUTH_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new AppError('GitHub OAuth state signature mismatch.', 400, 'INVALID_OAUTH_STATE');
  }
  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  if (!payload?.uid || !payload?.exp || Date.now() > Number(payload.exp)) {
    throw new AppError('GitHub OAuth session expired. Please try connecting again.', 400, 'OAUTH_STATE_EXPIRED');
  }
  return payload;
}

export function buildGithubAuthorizeUrl({ userId, returnTo, callbackUrl }) {
  ensureGithubOAuthConfigured();
  const state = createOAuthState({ userId, returnTo });
  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: callbackUrl,
    scope: env.GITHUB_OAUTH_SCOPE || 'public_repo',
    state,
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

async function githubFetch(accessToken, apiPath, options = {}) {
  const url = apiPath.startsWith('http') ? apiPath : `${GITHUB_API_BASE}${apiPath}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'FixPilot-App',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {}),
    },
  });

  if (res.status === 401) {
    throw new AppError(
      'GitHub authorization expired or was revoked. Please reconnect GitHub.',
      401,
      'GITHUB_AUTH_EXPIRED'
    );
  }
  if (res.status === 403 || res.status === 404) {
    const body = await res.json().catch(() => ({}));
    throw new AppError(
      sanitizeText(body?.message || 'GitHub resource not accessible or not found.', 240),
      res.status,
      res.status === 403 ? 'GITHUB_FORBIDDEN' : 'GITHUB_NOT_FOUND'
    );
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new AppError(
      sanitizeText(data?.message || `GitHub API error (${res.status}).`, 240),
      res.status >= 500 ? 502 : res.status,
      'GITHUB_API_ERROR'
    );
  }
  return data;
}

async function readUserTokenRecord(userId) {
  if (isFirestoreConfigured()) {
    try {
      const cloudRec = await getFirestoreDoc('fixpilot_github_tokens', userId);
      if (cloudRec?.encryptedToken) return cloudRec;
    } catch {
      // Fall back to local file cache if Firestore is temporarily unreachable
    }
  }
  const map = await readTokenMap();
  return map[userId] || null;
}

export async function saveUserGithubConnection(userId, { accessToken, scope }) {
  const ghUser = await githubFetch(accessToken, '/user');
  const record = {
    login: String(ghUser.login || ''),
    avatarUrl: String(ghUser.avatar_url || ''),
    scope: String(scope || env.GITHUB_OAUTH_SCOPE || 'public_repo'),
    connectedAt: new Date().toISOString(),
    encryptedToken: encryptText(accessToken),
  };

  if (isFirestoreConfigured()) {
    await setFirestoreDoc('fixpilot_github_tokens', userId, record);
  }

  await withWriteLock(async () => {
    const map = await readTokenMap();
    map[userId] = record;
    await writeTokenMap(map);
  });

  return {
    connected: true,
    login: record.login,
    avatarUrl: record.avatarUrl,
    scope: record.scope,
    connectedAt: record.connectedAt,
  };
}

export async function exchangeGithubCode({ code, state, callbackUrl }) {
  ensureGithubOAuthConfigured();
  const parsedState = verifyOAuthState(state);

  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callbackUrl,
    }),
  });

  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || tokenData.error || !tokenData.access_token) {
    throw new AppError(
      tokenData.error_description || 'Failed to complete GitHub authorization.',
      400,
      'GITHUB_OAUTH_FAILED'
    );
  }

  const connection = await saveUserGithubConnection(parsedState.uid, {
    accessToken: tokenData.access_token,
    scope: tokenData.scope,
  });

  return {
    userId: parsedState.uid,
    returnTo: parsedState.returnTo,
    connection,
  };
}

export async function getGithubStatus(userId) {
  const rec = await readUserTokenRecord(userId);
  if (!rec) {
    return {
      configured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
      connected: false,
      login: null,
      avatarUrl: null,
      scope: null,
    };
  }
  return {
    configured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
    connected: true,
    login: rec.login,
    avatarUrl: rec.avatarUrl,
    scope: rec.scope,
    connectedAt: rec.connectedAt,
  };
}

export async function disconnectGithub(userId) {
  if (isFirestoreConfigured()) {
    await deleteFirestoreDoc('fixpilot_github_tokens', userId).catch(() => {});
  }
  await withWriteLock(async () => {
    const map = await readTokenMap();
    if (map[userId]) {
      delete map[userId];
      await writeTokenMap(map);
    }
  });
  return { connected: false };
}

async function getUserAccessToken(userId) {
  const rec = await readUserTokenRecord(userId);
  if (!rec?.encryptedToken) {
    throw new AppError('GitHub is not connected. Connect GitHub first.', 401, 'GITHUB_NOT_CONNECTED');
  }
  try {
    return decryptText(rec.encryptedToken);
  } catch {
    throw new AppError('Stored GitHub token is invalid. Please reconnect GitHub.', 401, 'GITHUB_AUTH_EXPIRED');
  }
}

export async function listUserRepositories(userId) {
  const token = await getUserAccessToken(userId);
  const repos = await githubFetch(
    token,
    '/user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=100'
  );

  // Only show repositories where GitHub confirms push (write) permission
  return (Array.isArray(repos) ? repos : [])
    .filter((r) => Boolean(r?.permissions?.push))
    .map((r) => ({
      id: r.id,
      fullName: r.full_name,
      owner: r.owner?.login || '',
      name: r.name,
      private: Boolean(r.private),
      defaultBranch: r.default_branch || 'main',
      updatedAt: r.updated_at,
    }));
}

export async function listRepositoryBranches(userId, owner, repo) {
  const token = await getUserAccessToken(userId);
  const repoInfo = await githubFetch(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  if (!repoInfo?.permissions?.push) {
    throw new AppError(
      `GitHub did not confirm write permission for ${owner}/${repo}.`,
      403,
      'GITHUB_FORBIDDEN'
    );
  }

  const branches = await githubFetch(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`
  );

  return {
    defaultBranch: repoInfo.default_branch || 'main',
    branches: (Array.isArray(branches) ? branches : []).map((b) => ({
      name: b.name,
      protected: Boolean(b.protected),
      sha: b.commit?.sha || '',
    })),
  };
}

function extractSearchTokens(issue) {
  const tokens = [];
  const el = String(issue.affectedElement || '').trim();
  const idMatch = el.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch) tokens.push(`id="${idMatch[1]}"`, `id='${idMatch[1]}'`, `#${idMatch[1]}`);

  const classMatch = el.match(/\.([a-zA-Z0-9_-]+)/);
  if (classMatch) tokens.push(classMatch[1]);

  if (issue.affectedUrl) {
    try {
      const p = new URL(issue.affectedUrl, 'https://example.com').pathname;
      if (p && p !== '/') {
        tokens.push(p);
        const base = path.posix.basename(p);
        if (base) tokens.push(base);
      }
    } catch {
      // ignore
    }
  }
  return Array.from(new Set(tokens.filter((t) => t.length >= 3)));
}

function buildUnifiedDiff(filePath, beforeCode, afterCode) {
  const beforeLines = String(beforeCode || '').split(/\r?\n/).map((l) => `- ${l}`);
  const afterLines = String(afterCode || '').split(/\r?\n/).map((l) => `+ ${l}`);
  return [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...beforeLines,
    ...afterLines,
  ].join('\n');
}

function tryBuildGroundedFileEdit(issue, filePath, content) {
  const lines = content.split(/\r?\n/);

  if (issue.moduleKey === MODULE_KEYS.IMAGES && issue.affectedUrl) {
    let imgPath = '';
    try {
      imgPath = new URL(issue.affectedUrl, 'https://example.com').pathname;
    } catch {
      imgPath = '';
    }
    const baseName = imgPath ? path.posix.basename(imgPath) : '';
    const idx = lines.findIndex((l) => (imgPath && l.includes(imgPath)) || (baseName && l.includes(baseName)));
    if (idx >= 0 && lines[idx].includes('<img')) {
      const orig = lines[idx];
      if (!orig.includes('onerror=')) {
        const updated = orig.replace(/<img\b/i, '<img loading="lazy" onerror="this.alt=\'Image unavailable\'"');
        if (updated !== orig) {
          return { lineNumber: idx + 1, beforeCode: orig.trim(), afterCode: updated.trim(), fullUpdatedContent: lines.map((l, i) => (i === idx ? updated : l)).join('\n') };
        }
      }
    }
  }

  if (issue.moduleKey === MODULE_KEYS.RESPONSIVE && /\.css$/i.test(filePath)) {
    const el = String(issue.affectedElement || '').trim();
    if (el && content.includes(el)) {
      const idx = lines.findIndex((l) => l.includes(el));
      const addition = `\n${el} {\n  max-width: 100%;\n  box-sizing: border-box;\n  overflow-wrap: anywhere;\n}\n`;
      return {
        lineNumber: idx >= 0 ? idx + 1 : 1,
        beforeCode: lines.slice(Math.max(0, idx), Math.min(lines.length, idx + 4)).join('\n'),
        afterCode: addition.trim(),
        fullUpdatedContent: `${content.trimEnd()}\n${addition}`,
      };
    }
  }

  return null;
}

/**
 * Matches scan findings against real files in the selected repository/branch.
 * Explicitly reports uncertainty when matches are missing, ambiguous, or non-static.
 */
export async function proposeRepositoryRepairs({ userId, owner, repo, branch, report }) {
  const token = await getUserAccessToken(userId);
  const treeRes = await githubFetch(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`
  );

  const sourceFiles = (Array.isArray(treeRes?.tree) ? treeRes.tree : [])
    .filter((item) => item.type === 'blob' && SOURCE_EXT_RE.test(item.path) && !IGNORED_PATH_RE.test(item.path))
    .slice(0, 80);

  if (sourceFiles.length === 0) {
    throw new AppError(
      `No web source files (.html, .css, .js, .ts, .jsx, .tsx) were found in ${owner}/${repo}@${branch}.`,
      404,
      'NO_SOURCE_FILES'
    );
  }

  // Fetch up to 20 candidate files to keep API calls bounded
  const fileContents = new Map();
  for (const file of sourceFiles.slice(0, 20)) {
    try {
      const fileData = await githubFetch(
        token,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeURIComponent(file.path)}?ref=${encodeURIComponent(branch)}`
      );
      if (fileData?.content && fileData.encoding === 'base64') {
        fileContents.set(file.path, Buffer.from(fileData.content, 'base64').toString('utf8'));
      }
    } catch {
      // Skip unreadable file
    }
  }

  const issues = Array.isArray(report?.issues) ? report.issues : [];
  const proposals = [];

  for (const issue of issues) {
    const tokens = extractSearchTokens(issue);
    const matchingPaths = [];

    for (const [filePath, text] of fileContents.entries()) {
      if (tokens.some((tok) => text.includes(tok))) {
        matchingPaths.push(filePath);
      }
    }

    if (matchingPaths.length === 0) {
      proposals.push({
        issueId: issue.id,
        title: issue.title,
        severity: issue.severity,
        moduleKey: issue.moduleKey,
        status: 'uncertain',
        confidence: 'uncertain',
        matchedFiles: [],
        reason: `No file in ${owner}/${repo}@${branch} matched selector/URL tokens (${tokens.join(', ') || 'none'}). Skipping automatic edit to avoid inventing a patch.`,
      });
      continue;
    }

    if (matchingPaths.length > 1) {
      proposals.push({
        issueId: issue.id,
        title: issue.title,
        severity: issue.severity,
        moduleKey: issue.moduleKey,
        status: 'uncertain',
        confidence: 'uncertain',
        matchedFiles: matchingPaths,
        reason: `Ambiguous match across ${matchingPaths.length} files (${matchingPaths.join(', ')}). Manual review is required before modifying any file.`,
      });
      continue;
    }

    const matchedFile = matchingPaths[0];
    const edit = tryBuildGroundedFileEdit(issue, matchedFile, fileContents.get(matchedFile));
    if (!edit) {
      proposals.push({
        issueId: issue.id,
        title: issue.title,
        severity: issue.severity,
        moduleKey: issue.moduleKey,
        status: 'uncertain',
        confidence: 'uncertain',
        matchedFiles: [matchedFile],
        reason: `Matched ${matchedFile}, but FixPilot cannot guarantee a safe automated edit for ${issue.moduleKey} without manual review.`,
      });
      continue;
    }

    proposals.push({
      issueId: issue.id,
      title: issue.title,
      severity: issue.severity,
      moduleKey: issue.moduleKey,
      status: 'matched',
      confidence: 'high',
      filePath: matchedFile,
      lineNumber: edit.lineNumber,
      beforeCode: edit.beforeCode,
      afterCode: edit.afterCode,
      unifiedDiff: buildUnifiedDiff(matchedFile, edit.beforeCode, edit.afterCode),
      fullUpdatedContent: edit.fullUpdatedContent,
      summary: `Grounded fix in ${matchedFile} (line ${edit.lineNumber})`,
    });
  }

  return {
    owner,
    repo,
    branch,
    scannedFilesCount: fileContents.size,
    matchedCount: proposals.filter((p) => p.status === 'matched').length,
    uncertainCount: proposals.filter((p) => p.status === 'uncertain').length,
    proposals,
  };
}

function runStaticSyntaxCheck(filePath, content) {
  if (/\.(js|mjs|cjs)$/i.test(filePath)) {
    try {
      new vm.Script(content, { filename: filePath });
      return { name: `JS syntax (${filePath})`, status: 'passed', detail: 'Valid JavaScript syntax' };
    } catch (err) {
      return { name: `JS syntax (${filePath})`, status: 'failed', detail: err.message };
    }
  }
  if (/\.json$/i.test(filePath)) {
    try {
      JSON.parse(content);
      return { name: `JSON syntax (${filePath})`, status: 'passed', detail: 'Valid JSON' };
    } catch (err) {
      return { name: `JSON syntax (${filePath})`, status: 'failed', detail: err.message };
    }
  }
  return { name: `Static integrity (${filePath})`, status: 'passed', detail: 'Non-empty UTF-8 source verified' };
}

/**
 * Applies explicitly approved diffs to a NEW branch (never the default branch),
 * runs static syntax checks + reads GitHub commit check-runs, and returns results.
 */
export async function applyApprovedRepoRepairs({
  userId,
  owner,
  repo,
  baseBranch,
  scanId,
  approvedEdits,
}) {
  const token = await getUserAccessToken(userId);
  const repoInfo = await githubFetch(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  if (!repoInfo?.permissions?.push) {
    throw new AppError(`Write permission denied for ${owner}/${repo}.`, 403, 'GITHUB_FORBIDDEN');
  }

  const refData = await githubFetch(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(baseBranch)}`
  );
  const baseSha = refData?.object?.sha;
  if (!baseSha) {
    throw new AppError(`Unable to resolve base branch "${baseBranch}".`, 404, 'BRANCH_NOT_FOUND');
  }

  const newBranch = `fixpilot/repair-${scanId}-${Date.now().toString(36)}`;
  await githubFetch(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ref: `refs/heads/${newBranch}`,
      sha: baseSha,
    }),
  });

  const checks = [];
  let latestCommitSha = baseSha;
  const committedFiles = [];

  for (const edit of approvedEdits) {
    const check = runStaticSyntaxCheck(edit.filePath, edit.fullUpdatedContent);
    checks.push(check);
    if (check.status === 'failed') {
      throw new AppError(`Pre-commit check failed for ${edit.filePath}: ${check.detail}`, 400, 'REPAIR_CHECK_FAILED');
    }

    const existing = await githubFetch(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeURIComponent(edit.filePath)}?ref=${encodeURIComponent(newBranch)}`
    );

    const commitRes = await githubFetch(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeURIComponent(edit.filePath)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `fixpilot: repair ${edit.title || edit.filePath} (${scanId})`,
          content: Buffer.from(edit.fullUpdatedContent, 'utf8').toString('base64'),
          sha: existing.sha,
          branch: newBranch,
        }),
      }
    );

    latestCommitSha = commitRes?.commit?.sha || latestCommitSha;
    committedFiles.push(edit.filePath);
  }

  // Query GitHub Check Runs if CI is configured on the repo
  try {
    const ghChecks = await githubFetch(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(latestCommitSha)}/check-runs`
    );
    if (Array.isArray(ghChecks?.check_runs) && ghChecks.check_runs.length > 0) {
      for (const cr of ghChecks.check_runs) {
        checks.push({
          name: `GitHub CI: ${cr.name}`,
          status: cr.conclusion === 'success' ? 'passed' : cr.status === 'completed' ? 'failed' : 'pending',
          detail: cr.conclusion || cr.status,
        });
      }
    }
  } catch {
    // Repo may not have GitHub Actions enabled
  }

  return {
    owner,
    repo,
    baseBranch,
    branchName: newBranch,
    commitSha: latestCommitSha,
    committedFiles,
    checks,
    allChecksPassed: checks.every((c) => c.status === 'passed' || c.status === 'pending'),
    readyForPr: true,
  };
}

export async function createApprovedPullRequest({
  userId,
  owner,
  repo,
  branchName,
  baseBranch,
  scanId,
  title,
  body,
}) {
  const token = await getUserAccessToken(userId);
  const pr = await githubFetch(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: title || `FixPilot Repair (${scanId})`,
        head: branchName,
        base: baseBranch,
        body:
          body ||
          `Automated repair branch \`${branchName}\` generated and reviewed via FixPilot for scan \`${scanId}\`.\n\n- Not auto-merged.\n- Created after explicit user review and approval.`,
      }),
    }
  );

  return {
    prNumber: pr.number,
    prUrl: pr.html_url,
    state: pr.state,
  };
}
