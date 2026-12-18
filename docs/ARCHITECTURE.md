# FixPilot Architecture (Phase 1: Analyze Mode)

## 1. System Overview
FixPilot is a full-stack AI-powered website diagnostics platform using an Express.js (ES Modules) backend, Playwright Chromium automation engine, deterministic scoring & evidence pipeline, Google Gen AI (`@google/genai`) structured diagnosis, and a vanilla HTML5/CSS3/ES Module SaaS frontend.

## 2. Services & Ports
- **FixPilot App & API**: `http://localhost:3000` (serves `frontend/` static assets and `/api/*` endpoints)
- **DemoStore Target App**: `http://localhost:4000` (independent local e-commerce site with 9 intentional defects and healthy controls)

## 3. Shared Data Contracts

### 3.1 Testing Module Output (`backend/testing/*.js`)
Every module returns:
```json
{
  "moduleKey": "brokenLinks",
  "status": "passed | issues_found | unavailable | skipped",
  "measurable": true,
  "totalChecks": 10,
  "passedChecks": 9,
  "failedChecks": 1,
  "needsReviewChecks": 0,
  "skippedChecks": 0,
  "summary": "Human-readable summary",
  "metrics": {},
  "issues": [],
  "screenshots": []
}
```

### 3.2 Normalized Issue Object
```json
{
  "id": "iss_abc123",
  "moduleKey": "brokenLinks",
  "category": "Broken Links",
  "title": "Navigation link returns HTTP 404",
  "severity": "high",
  "verificationStatus": "confirmed",
  "affectedUrl": "http://localhost:4000/missing-deals",
  "affectedElement": "a[href='/missing-deals']",
  "expectedBehavior": "Navigation link should return HTTP 2xx or 3xx.",
  "observedBehavior": "Destination returned HTTP 404 Not Found.",
  "evidence": {},
  "screenshotFilename": null,
  "screenshotUrl": null,
  "dedupeKey": "brokenLinks::http://localhost:4000/missing-deals::404"
}
```

### 3.3 Health Scoring Weights
- `brokenLinks`: 10%
- `buttonFunctionality`: 15%
- `imageIntegrity`: 10%
- `formFunctionality`: 15%
- `javascriptStability`: 15%
- `apiReliability`: 10%
- `mobileResponsiveness`: 10%
- `loadingPerformance`: 10%
- `layoutStability`: 5%

### 3.4 Phase 2 Extensibility (Repair Mode)
- `mode` parameter is explicitly modeled across API payloads and reports (`analyze` in Phase 1).
- `frontend/repair.html` and UI placeholders expose Repair Mode as Coming Soon.
- Reports include `phase2Handoff` metadata and deterministic `issue.id` + `affectedElement` + `aiDiagnosis.issueExplanations` structured for future GitHub code mapping and patch generation.
