# FixPilot REST API Contract

All endpoints return JSON (except SSE stream, static frontend pages, and PNG screenshot binary responses).

## Authentication & Ownership
When `POST /api/scans` creates a scan, the backend generates a `sessionToken` and:
1. Returns `sessionToken` in the JSON body.
2. Sets an `HttpOnly`, `SameSite=Lax` cookie `fixpilot_session` (reusing an existing valid session cookie if sent).
Protected scan endpoints (`GET /api/scans/:id`, `/events`, `/report`, `/screenshots/:filename`, `POST /cancel`, `POST /diagnosis`) verify ownership via either:
- `fixpilot_session` cookie matching the scan's `sessionToken`, OR
- `X-FixPilot-Token` request header matching `sessionToken`, OR
- `?token=` query parameter matching `sessionToken` (used by `EventSource` and `<img>` tags when needed).

## Endpoints

### `GET /api/health`
Returns service readiness and configuration status.

### `POST /api/scans`
Creates and queues a new website scan.
- Body: `{ "url": "http://localhost:4000", "authorized": true, "mode": "analyze", "useDemo": false }`
- `201 Created`: `{ "scanId", "sessionToken", "status", "targetUrl", "isDemoTarget", "createdAt", "eventsUrl", "reportUrl" }`

### `GET /api/scans/:id`
Returns current scan state, active stage/module, completed/remaining checks, elapsed time, and issue count.

### `GET /api/scans/:id/events`
Server-Sent Events (`text/event-stream`). Replays buffered progress events upon reconnection (`Last-Event-ID`).
Event types:
- `scan:snapshot`
- `scan:stage`
- `scan:module_complete`
- `scan:issue`
- `scan:complete`
- `scan:error`
- `scan:cancelled`

### `GET /api/scans/:id/report`
Returns the full structured scan report JSON. Add `?download=true` to receive `Content-Disposition: attachment`.

### `GET /api/scans/:id/screenshots/:filename`
Streams a captured PNG screenshot for the scan.

### `POST /api/scans/:id/cancel`
Signals cancellation to an active or queued scan.

### `POST /api/scans/:id/diagnosis`
Retries Gemini AI diagnosis for an existing completed or partial scan and updates the report.
