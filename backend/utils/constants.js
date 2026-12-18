export const SCAN_STATES = Object.freeze({
  QUEUED: 'QUEUED',
  VALIDATING: 'VALIDATING',
  LAUNCHING: 'LAUNCHING',
  RUNNING: 'RUNNING',
  ANALYZING: 'ANALYZING',
  COMPLETED: 'COMPLETED',
  PARTIAL: 'PARTIAL',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
  EXPIRED: 'EXPIRED',
});

export const TERMINAL_STATES = new Set([
  SCAN_STATES.COMPLETED,
  SCAN_STATES.PARTIAL,
  SCAN_STATES.CANCELLED,
  SCAN_STATES.FAILED,
  SCAN_STATES.EXPIRED,
]);

export const SCAN_STAGES = Object.freeze([
  { key: 'validating', label: 'Validating URL', weight: 4 },
  { key: 'launching', label: 'Launching Chromium', weight: 6 },
  { key: 'loading', label: 'Loading website', weight: 8 },
  { key: 'links', label: 'Inspecting links', weight: 8 },
  { key: 'buttons', label: 'Testing interactions', weight: 10 },
  { key: 'images', label: 'Checking images', weight: 8 },
  { key: 'forms', label: 'Inspecting forms', weight: 8 },
  { key: 'javascript', label: 'Monitoring JavaScript', weight: 6 },
  { key: 'network', label: 'Analyzing network requests', weight: 8 },
  { key: 'responsive', label: 'Testing responsive layouts', weight: 10 },
  { key: 'performance', label: 'Measuring performance', weight: 6 },
  { key: 'cls', label: 'Checking layout stability', weight: 6 },
  { key: 'scoring', label: 'Calculating health score', weight: 4 },
  { key: 'ai', label: 'Generating AI diagnosis', weight: 5 },
  { key: 'report', label: 'Preparing report', weight: 3 },
]);

export const MODULE_KEYS = Object.freeze({
  LINKS: 'brokenLinks',
  BUTTONS: 'buttonFunctionality',
  IMAGES: 'imageIntegrity',
  FORMS: 'formFunctionality',
  JAVASCRIPT: 'javascriptStability',
  NETWORK: 'apiReliability',
  RESPONSIVE: 'mobileResponsiveness',
  PERFORMANCE: 'loadingPerformance',
  LAYOUT_STABILITY: 'layoutStability',
});

export const CATEGORY_WEIGHTS = Object.freeze({
  [MODULE_KEYS.LINKS]: 10,
  [MODULE_KEYS.BUTTONS]: 15,
  [MODULE_KEYS.IMAGES]: 10,
  [MODULE_KEYS.FORMS]: 15,
  [MODULE_KEYS.JAVASCRIPT]: 15,
  [MODULE_KEYS.NETWORK]: 10,
  [MODULE_KEYS.RESPONSIVE]: 10,
  [MODULE_KEYS.PERFORMANCE]: 10,
  [MODULE_KEYS.LAYOUT_STABILITY]: 5,
});

export const CATEGORY_LABELS = Object.freeze({
  [MODULE_KEYS.LINKS]: 'Broken Links',
  [MODULE_KEYS.BUTTONS]: 'Button Functionality',
  [MODULE_KEYS.IMAGES]: 'Image Integrity',
  [MODULE_KEYS.FORMS]: 'Form Functionality',
  [MODULE_KEYS.JAVASCRIPT]: 'JavaScript Stability',
  [MODULE_KEYS.NETWORK]: 'API Reliability',
  [MODULE_KEYS.RESPONSIVE]: 'Mobile Responsiveness',
  [MODULE_KEYS.PERFORMANCE]: 'Loading Performance',
  [MODULE_KEYS.LAYOUT_STABILITY]: 'Layout Stability',
});

export const SEVERITY = Object.freeze({
  CRITICAL: 'critical',
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
});

export const VERIFICATION_STATUS = Object.freeze({
  CONFIRMED: 'confirmed',
  NEEDS_REVIEW: 'needs_review',
  UNAVAILABLE: 'unavailable',
});

export const JS_SEVERITY_PENALTIES = Object.freeze({
  [SEVERITY.CRITICAL]: 40,
  [SEVERITY.HIGH]: 25,
  [SEVERITY.MEDIUM]: 10,
  [SEVERITY.LOW]: 3,
});

export const VIEWPORTS = Object.freeze([
  { name: 'mobile', label: 'Mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: 'tablet', label: 'Tablet', width: 768, height: 1024, isMobile: false, hasTouch: true },
  { name: 'desktop', label: 'Desktop', width: 1440, height: 900, isMobile: false, hasTouch: false },
]);

export const MODES = Object.freeze({
  ANALYZE: 'analyze',
  REPAIR: 'repair',
});
