# FixPilot Phase 2 Handoff: Repair Mode

Phase 1 implements **Analyze Mode** end-to-end while keeping the architecture ready for **Phase 2: Repair Mode** without rebuilding the platform.

## Already Prepared in Phase 1
1. **Mode Modeling**: `MODES.ANALYZE` and `MODES.REPAIR` are defined in `backend/utils/constants.js`, and `mode` is modeled in `POST /api/scans` validation (`backend/middleware/validation.js`), scan objects, and report `phase2Handoff` metadata.
2. **UI Entry Points**:
   - `frontend/index.html` includes the Repair Mode selector (`Coming Soon`).
   - `frontend/repair.html` outlines the planned Repair Mode workflow.
   - `frontend/dashboard.html` includes a disabled `Repair with AI (Phase 2 — Coming Soon)` action inside the Issue Details Drawer.
3. **Deterministic Issue Anchors**: Every issue carries a deterministic `id`, `moduleKey`, `affectedUrl`, `affectedElement` selector, `evidence`, and structured `aiDiagnosis.issueExplanations[issueId]` ready to map to repository source files.

## Remaining Requirements for Phase 2
1. **GitHub OAuth / App Integration**: Repository connection, branch selection, and scoped read/write permissions.
2. **Source Code Indexing & AST Mapping**: Map `affectedUrl`, `affectedElement`, and runtime stack traces to local/cloned repository files.
3. **Patch Generation & Diff Review**: Extend `backend/ai/` to generate unified diffs grounded in actual repo source files, plus an interactive diff viewer on `repair.html` / `dashboard.html`.
4. **User Approval Gate**: Explicit user approval state machine (`PATCH_PROPOSED` -> `APPROVED` -> `APPLIED`) before writing or committing any code change.
5. **Post-Repair Verification**: Re-run the Phase 1 Analyze Mode Playwright suite against the patched preview/branch to confirm defects are resolved without regressions.
