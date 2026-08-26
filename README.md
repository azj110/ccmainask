# Aster Hospitals Command Center

Lean TypeScript monorepo foundation for Milestones 0 and 1 only.

## Setup

```bash
nvm use
npm install
npx playwright install chromium
```

PowerShell may block `npm.ps1`; use `cmd /c npm ...` on this machine.

## Commands

```bash
npm run lint
npm run typecheck
npm test
npm run format:check
npm run build
npm run validate:product-truth
npm run test:data
npm run test:integration
npm run test:e2e
npm run test:a11y
npm run scan:secrets
npm run audit:deps
npm run diff:check
npm --workspace apps/api run dev
npm --workspace apps/web run dev
```

### Product-truth validation modes

- `validate:product-truth` defaults to **STRICT mode** locally: it reads the evidence HTML from `ASTER_UI_EVIDENCE_PATH` (default `C:\Users\shubh\AppData\Local\hermes\attachments\OCTA-Command-Center-Dashboard__v20.html`), verifies the expected source SHA-256, regenerates the 204 interaction rows, and requires exact CSV parity with committed output.
- `ASTER_PRODUCT_TRUTH_MODE=portable` switches to **PORTABLE mode** (hosted CI): it validates the committed interaction ledger artifact using an integrity digest and structural checks only, and does not read external HTML.
- Any `interaction_ledger.csv` change must be regenerated and reviewed in STRICT mode before commit.

API checks:

```bash
curl http://127.0.0.1:3000/health
curl http://127.0.0.1:3000/ready
curl http://127.0.0.1:3000/version
```

## Architecture Boundaries

- `apps/web`: React/Vite shell only. It renders unavailable/fail-closed states and no fake metrics.
- `apps/api`: same-origin TypeScript BFF foundation with `/health`, `/ready`, and `/version`. `/ready` intentionally stays static until live dependency checks exist.
- `packages/contracts`: shared Zod contracts for quality, scope, period/filter snapshots, metric envelopes, and session permissions.
- `packages/rules`: foundational deterministic rules only. The full 18-rule engine is intentionally not ported yet.

No microservices, Redux, Redis, Kubernetes, generated boilerplate, or speculative packages are included.

## PHI Rule

No patient name, UHID, phone, email, note, prescription, free text, restricted HTML, workbook source dump, PBIX/PBIP, or evidence original belongs in Git. Product-truth CSV ledgers are sanitized and explicitly allowed.

## Current Status

This is not production ready. It is a minimal Milestone 0/1 foundation with sanitized evidence ledgers, fail-closed contracts, foundational rules, a guarded API startup surface, and an unavailable-data web shell.
