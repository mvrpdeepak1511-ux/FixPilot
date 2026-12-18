import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/environment.js';
import { LIMITS } from '../config/limits.js';
import { sanitizeFilename } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('ScreenshotService');

export function normalizeScreenshotFilename(filename) {
  const clean = sanitizeFilename(filename || `capture_${Date.now()}.png`);
  return clean.toLowerCase().endsWith('.png') ? clean : `${clean}.png`;
}

export function getScanScreenshotDir(scanId) {
  const safeScanId = sanitizeFilename(scanId);
  if (!safeScanId) {
    throw new Error('Invalid scanId for screenshot directory.');
  }
  const resolvedBase = path.resolve(env.SCREENSHOTS_DIR);
  const targetDir = path.resolve(resolvedBase, safeScanId);
  if (!targetDir.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new Error('Unsafe screenshot directory path.');
  }
  return targetDir;
}

export async function ensureScanScreenshotDir(scanId) {
  const dir = getScanScreenshotDir(scanId);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export function buildScreenshotUrl(scanId, filename, sessionToken = '') {
  if (!scanId || !filename) return null;
  const safeName = normalizeScreenshotFilename(filename);
  const base = `/api/scans/${encodeURIComponent(scanId)}/screenshots/${encodeURIComponent(safeName)}`;
  return sessionToken ? `${base}?token=${encodeURIComponent(sessionToken)}` : base;
}

export async function saveScreenshotBuffer(scanId, filename, buffer, metadata = {}) {
  const dir = await ensureScanScreenshotDir(scanId);
  const safeName = normalizeScreenshotFilename(filename);
  const filePath = path.resolve(dir, safeName);
  if (!filePath.startsWith(`${dir}${path.sep}`)) {
    throw new Error('Unsafe screenshot file path.');
  }

  await fs.writeFile(filePath, buffer);
  return {
    filename: safeName,
    filePath,
    sizeBytes: buffer.length,
    capturedAt: new Date().toISOString(),
    ...metadata,
  };
}

export async function capturePageScreenshot(page, scanId, filename, options = {}) {
  const dir = await ensureScanScreenshotDir(scanId);
  const safeName = normalizeScreenshotFilename(filename);
  const filePath = path.resolve(dir, safeName);

  const buffer = await page.screenshot({
    fullPage: options.fullPage ?? false,
    type: 'png',
    timeout: options.timeout ?? 10000,
    animations: options.animations ?? 'disabled',
  });

  await fs.writeFile(filePath, buffer);
  return {
    filename: safeName,
    filePath,
    sizeBytes: buffer.length,
    label: options.label || safeName,
    viewport: options.viewport || null,
    capturedAt: new Date().toISOString(),
    url: buildScreenshotUrl(scanId, safeName, options.sessionToken),
  };
}

export async function captureElementScreenshot(locator, page, scanId, filename, options = {}) {
  const dir = await ensureScanScreenshotDir(scanId);
  const safeName = normalizeScreenshotFilename(filename);
  const filePath = path.resolve(dir, safeName);

  let buffer;
  try {
    buffer = await locator.screenshot({
      type: 'png',
      timeout: options.timeout ?? 5000,
    });
  } catch {
    buffer = await page.screenshot({
      fullPage: false,
      type: 'png',
      timeout: options.timeout ?? 8000,
    });
  }

  await fs.writeFile(filePath, buffer);
  return {
    filename: safeName,
    filePath,
    sizeBytes: buffer.length,
    label: options.label || safeName,
    capturedAt: new Date().toISOString(),
    url: buildScreenshotUrl(scanId, safeName, options.sessionToken),
  };
}

export async function getScreenshotPath(scanId, filename) {
  try {
    const dir = getScanScreenshotDir(scanId);
    const safeName = sanitizeFilename(filename);
    if (!safeName || !safeName.toLowerCase().endsWith('.png')) {
      return null;
    }
    const filePath = path.resolve(dir, safeName);
    if (!filePath.startsWith(`${dir}${path.sep}`)) {
      return null;
    }
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    return filePath;
  } catch {
    return null;
  }
}

export async function deleteScanScreenshots(scanId) {
  try {
    const dir = getScanScreenshotDir(scanId);
    await fs.rm(dir, { recursive: true, force: true });
    return true;
  } catch (err) {
    logger.warn('Failed to delete scan screenshots', { scanId, error: err.message });
    return false;
  }
}

export async function cleanupExpiredScreenshots(maxAgeMs = LIMITS.SCREENSHOT_RETENTION_MS) {
  try {
    await fs.mkdir(env.SCREENSHOTS_DIR, { recursive: true });
    const entries = await fs.readdir(env.SCREENSHOTS_DIR, { withFileTypes: true });
    const cutoff = Date.now() - maxAgeMs;
    let removedCount = 0;

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(env.SCREENSHOTS_DIR, entry.name);
      try {
        const stat = await fs.stat(dirPath);
        if (stat.mtimeMs < cutoff) {
          await fs.rm(dirPath, { recursive: true, force: true });
          removedCount += 1;
        }
      } catch {
        // Ignore transient stat/removal errors
      }
    }
    return removedCount;
  } catch {
    return 0;
  }
}
