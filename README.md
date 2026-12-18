# FixPilot — Your AI Website Engineer (Phase 1: Analyze Mode)

FixPilot is a full-stack, AI-powered website testing and diagnostics platform built with Node.js, Express 5, Playwright Chromium, Google Gen AI (`@google/genai`), and vanilla HTML5/CSS3/ES Modules.

## Application URLs
- **FixPilot App & API**: `http://localhost:3000`
- **DemoStore Target App**: `http://localhost:4000`

## Installation & Setup
```powershell
cd fixpilot
npm.cmd install
npm.cmd run setup
```
(`npm.cmd run setup` creates `.env` from `.env.example` if missing and installs Playwright Chromium.)

## Environment Configuration (`.env`)
Configure `.env` (never commit real API keys):
- `PORT=3000`, `DEMO_PORT=4000`, `HOST=127.0.0.1`
- `AUTHORIZED_DOMAINS=localhost,127.0.0.1`
- `DEMO_STORE_URL=http://localhost:4000`
- `ALLOW_LOCAL_DEMO=true`
- `PASSIVE_EXTERNAL_MODE=true`
- `GEMINI_API_KEY=` (leave blank to test deterministic rule-based fallback, or set your Gemini API key for live AI diagnosis)
- `GEMINI_MODEL=gemini-3.8-flash`
- `AI_ENABLED=true`

## Running Locally
Start both FixPilot (`:3000`) and DemoStore (`:4000`):
```powershell
npm.cmd run dev
```
Start FixPilot only:
```powershell
npm.cmd start
```

## Running Tests
```powershell
npm.cmd test
npm.cmd run test:e2e
```

## Documentation
- [Architecture](docs/ARCHITECTURE.md)
- [REST API](docs/API.md)
- [Testing & Verification](docs/TESTING.md)
- [Development Progress](docs/PROGRESS.md)
- [Phase 2 Handoff](docs/PHASE_2_HANDOFF.md)
