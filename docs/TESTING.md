# FixPilot Testing Guide & Verification Report

## 1. Test Suites

### Unit Tests (`tests/unit/`)
- `scoringService.test.js` (9 tests): Deterministic category weights, count-based ratios, JavaScript penalty deductions, LCP/FCP/TTFB/CLS performance thresholds, Insufficient Data rules (<60% coverage, <4 measurable categories, navigation failure), classification boundaries, and critical warning propagation.
- `evidenceAndReport.test.js` (3 tests): Issue normalization, deduplication by `dedupeKey`, screenshot URL tokenization, deterministic severity/status sorting, report construction, and JSON export serialization.
- `security.test.js` (9 tests): HTTP/HTTPS protocol restriction, SSRF blocking of loopback/private/link-local/metadata IPs, FixPilot port self-targeting rejection, authorized DemoStore exception, passive external mode enforcement, and header/token/stack-trace redaction.
- `aiDiagnosis.test.js` (4 tests): Zod structured response validation, hallucinated `issueId` filtering, rule-based fallback when `AI_ENABLED=false` or `GEMINI_API_KEY` is missing, and prompt credential redaction.

### Integration Tests (`tests/integration/`)
- `demoStore.test.js` (2 tests): Verifies DemoStore healthy endpoints (`200 /api/health`, `200 /api/newsletter`), static pages/assets, and intentional defects (`404 /clearance-vault`, `404 /assets/missing-headphones.png`, `503 /api/products/featured`, `500 /api/contact`, `2600ms` delayed `/api/assets/slow-promo.css`).
- `api.test.js` (4 tests): Verifies Express `createApp()` `/api/health`, static frontend pages, `POST /api/scans` schema validation and SSRF blocking, ownership enforcement (cookie / `X-FixPilot-Token` / `?token=`), live SSE streaming, scan cancellation, `/report` & `?download=true`, `/diagnosis` retry, and PNG `/screenshots/:filename` retrieval.

### End-to-End Browser Tests (`tests/e2e/`)
- `fixpilot.e2e.test.js` (2 tests): Launches real FixPilot + DemoStore servers and drives headless Playwright Chromium through:
  1. Opening `index.html`, clicking **Try Demo Website**, streaming real SSE stages on `scan.html`, auto-navigating to `dashboard.html`, confirming detection of all 9 DemoStore defects without false positives on healthy controls, testing issue search/filtering + Issue Details Drawer, JSON export download, `history.html`, `repair.html`, and verifying Desktop (`1440x900`) and Mobile (`390x844`) responsive layouts with zero horizontal overflow and zero FixPilot console/page errors.
  2. Live scan cancellation workflow on `scan.html` via **Cancel Scan**.

## 2. Running Tests (Windows PowerShell & POSIX)
```powershell
npm.cmd test
npm.cmd run test:e2e
```
(Or `npm test` / `npm run test:e2e` where PowerShell script execution is enabled.)
