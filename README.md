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
npm run test:infra
npm run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=false
npm run synth:infra:prod -- -c account=417675911859 -c region=ap-south-1 -c webDomainNames=command.example.com -c cloudFrontCertificateArn=arn:aws:acm:us-east-1:417675911859:certificate/<id> -c apiRuntimeReady=false
npm --workspace apps/api run dev
npm --workspace apps/web run dev
```

Runtime-true CDK synth also requires an immutable API image digest, in-region secret and ALB certificate ARNs, and a Route53 alias contract:

```bash
-c albOriginHostname=api-origin.command.example.com
-c albOriginHostedZoneId=<route53-hosted-zone-id>
-c albOriginHostedZoneName=command.example.com
```

That runtime-true synth is template smoke only; it does not verify live DNS, hosted-zone ownership, ACM issuance, or certificate SAN coverage.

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
- `apps/api`: same-origin TypeScript BFF foundation with `/health`, `/ready`, and `/version`. `/ready` intentionally stays static until live dependency checks exist, and the current production startup path still fails closed without reviewed runtime repositories.
- `packages/contracts`: shared Zod contracts for quality, scope, period/filter snapshots, metric envelopes, and session permissions.
- `packages/rules`: foundational deterministic rules only. The full 18-rule engine is intentionally not ported yet.

No microservices, Redux, Redis, Kubernetes, generated boilerplate, or speculative packages are included.

See `docs/engineering/m8_aws_cdk_foundation.md` for the AWS CDK foundation. `apiRuntimeReady=false` is the default smoke mode, and the `m8-runtime` blocker means there is still no honest production API runtime claim.

## PHI Rule

No patient name, UHID, phone, email, note, prescription, free text, restricted HTML, workbook source dump, PBIX/PBIP, or evidence original belongs in Git. Product-truth CSV ledgers are sanitized and explicitly allowed.

## Current Status

This is not production ready. It is a minimal Milestone 0/1 foundation with sanitized evidence ledgers, fail-closed contracts, foundational rules, a guarded API startup surface, and an unavailable-data web shell.
