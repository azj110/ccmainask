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
npm run preflight:runtime
npm run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=false
npm run synth:infra:prod -- -c account=417675911859 -c region=ap-south-1 -c webDomainNames=command.example.com -c cloudFrontCertificateArn=arn:aws:acm:us-east-1:417675911859:certificate/<id> -c apiRuntimeReady=false
npm --workspace apps/api run dev
npm --workspace apps/web run dev
```

Runtime-true CDK synth also requires an immutable API image digest, in-region secret and ALB certificate ARNs, the concrete ALB origin TLS hostname, and regional prefix-list IDs:

```bash
-c albOriginHostname=api-origin.command.example.com
-c cloudFrontOriginPrefixListId=<cloudfront-origin-facing-prefix-list-id>
-c s3PrefixListId=<ap-south-1-s3-prefix-list-id>
-c dynamodbPrefixListId=<ap-south-1-dynamodb-prefix-list-id>
-c redshiftMode=serverless
-c redshiftDatabase=<database>
-c redshiftWorkgroupName=<workgroup>
-c redshiftSecretArn=arn:aws:secretsmanager:ap-south-1:417675911859:secret:<name>
-c governanceRateLimitMax=30
-c governanceRateLimitWindowSeconds=60
```

That runtime-true synth is template smoke only; it does not verify live DNS, ACM issuance, certificate SAN coverage, prefix-list freshness, ALB reachability, or deploy readiness.

Before first deploy, verify there is no prior public protected ALB from an out-of-band or earlier template. If one exists, do a staged deployment that first disables deletion protection and verifies cleanup, then replace it with the internal ALB with deletion protection re-enabled. No AWS deployment has been performed from this branch.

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
- `apps/api`: same-origin TypeScript BFF foundation with cheap `/health`, cached/single-flight dependency-aware `/ready`, and `/version`. Production startup builds reviewed runtime adapters only under `NODE_ENV=production`; dev/test construction stays dependency-injected and offline.
- `packages/runtime`: production AWS adapter package for DynamoDB auth/session/governance state, DynamoDB governance config, DynamoDB governed-mutation rate limiting, Redshift Data API SQL, SQS governed-job dispatch, config preflight, and readiness checks. Unit tests inject clients and do not call AWS.
- `packages/contracts`: shared Zod contracts for quality, scope, period/filter snapshots, metric envelopes, and session permissions.
- `packages/rules`: foundational deterministic rules only. The full 18-rule engine is intentionally not ported yet.

No microservices, Redux, Redis, Kubernetes, generated boilerplate, or speculative packages are included.

See `docs/engineering/m8_aws_cdk_foundation.md` and `docs/engineering/production_runtime.md` for the AWS CDK/runtime contract. `apiRuntimeReady=false` remains the default smoke mode; runtime mode is fail-closed until image digest, ALB origin TLS hostname, certificate, CloudFront-origin prefix list, Redshift, queue/table endpoint, and secret context are supplied.

## PHI Rule

No patient name, UHID, phone, email, note, prescription, free text, restricted HTML, workbook source dump, PBIX/PBIP, or evidence original belongs in Git. Product-truth CSV ledgers are sanitized and explicitly allowed.

## Current Status

This is not live-deployed. The production runtime wiring is present and offline-tested, but external bootstrap, real configuration records, worker/provider integrations, image publishing, and deployment remain blocked.
