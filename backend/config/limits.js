function parseIntLimit(val, fallback) {
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const LIMITS = {
  MAX_CONCURRENT_SCANS: parseIntLimit(process.env.MAX_CONCURRENT_SCANS, 2),
  MAX_PRIMARY_PAGES: parseIntLimit(process.env.MAX_PRIMARY_PAGES, 1),
  MAX_LINKS_PER_SCAN: parseIntLimit(process.env.MAX_LINKS_PER_SCAN, 30),
  MAX_BUTTON_INTERACTIONS: parseIntLimit(process.env.MAX_BUTTON_INTERACTIONS, 15),
  NAVIGATION_TIMEOUT_MS: parseIntLimit(process.env.NAVIGATION_TIMEOUT_MS, 30000),
  INTERACTION_TIMEOUT_MS: parseIntLimit(process.env.INTERACTION_TIMEOUT_MS, 5000),
  TOTAL_SCAN_TIMEOUT_MS: parseIntLimit(process.env.TOTAL_SCAN_TIMEOUT_MS, 120000),
  SCREENSHOT_RETENTION_MS: parseIntLimit(process.env.SCREENSHOT_RETENTION_MS, 30 * 60 * 1000),
  REPORT_RETENTION_MS: parseIntLimit(process.env.REPORT_RETENTION_MS, 60 * 60 * 1000),
  LOCAL_HISTORY_LIMIT: parseIntLimit(process.env.LOCAL_HISTORY_LIMIT, 10),
  RATE_LIMIT_WINDOW_MS: parseIntLimit(process.env.RATE_LIMIT_WINDOW_MS, 60 * 1000),
  RATE_LIMIT_MAX_REQUESTS: parseIntLimit(process.env.RATE_LIMIT_MAX_REQUESTS, 60),
  SCAN_CREATE_RATE_LIMIT_MAX: parseIntLimit(process.env.SCAN_CREATE_RATE_LIMIT_MAX, 10),
  CLEANUP_INTERVAL_MS: 60 * 1000,
  LINK_CHECK_TIMEOUT_MS: 8000,
};
