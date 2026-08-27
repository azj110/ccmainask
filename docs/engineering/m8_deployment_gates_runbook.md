# M8 Deployment Gates Runbook

Status: offline gate/runbook only. This worktree does not claim readiness or live deployment.

## Guardrails

- Do not run AWS CLI/API/auth/bootstrap, CDK bootstrap, CDK diff against a live account, deployment, live database, browser smoke, or secret lookup from this branch.
- Run nonprod sequencing before prod. Prod needs explicit owner identity, approver identity, rollback reference, and release evidence.
- Initial foundation creation remains a manual prerequisite owned by the AWS account team. These scripts do not create the account foundation, OIDC provider, hosted zones, certificates, secrets, Redshift objects, or deployment roles.

## Identity Inputs

Required external inputs:

- Deployment owner and accountable approver.
- Exact GitHub `owner/repo` and `refs/heads/...` branch if a pipeline is later enabled.
- Existing GitHub OIDC provider ARN if a pipeline is later enabled.
- Change/advisory approval id for prod.
- Current and previous release evidence manifests for rollback.

`scripts/deployment/pipeline-context-gate.mjs` validates exact owner/repo/branch/provider context and may return `identityValidated:true`, but it always returns `enabled:false` / `ready:false` because this repo does not verify an existing role, workflow, or resource permissions against AWS or GitHub. It forbids wildcard repo/ref, personal-account assumptions, administrator access, and bootstrap deploy-role assumptions. No OIDC provider, deploy role, or workflow is added.

## Redshift Migrations

Preflight only:

```bash
npm run gate:migrations -- --stage nonprod --account 417675911859 --region ap-south-1 --database <database>
```

The migration gate checks deterministic ordering under `infra/redshift/migrations`, contiguous unique version prefixes, SHA-256 manifest, forward-only SQL, no transaction control in migration files, no destructive/down migration, expected stage/account/region/database, migration table metadata, checksum drift detection, and serial lock policy. The SQL policy scan is lexer-aware for literals, quoted identifiers, comments, and dollar quotes.

Dry-run is the default. `--apply` is explicit and uses Redshift Data API `BatchExecuteStatement` without setting `ExecutionMode`; the API default is one serial transaction for all `Sqls` entries, rolling back all work if any statement fails. The runner sends one bootstrap transaction batch and one lock/migration-statements/manifest-insert transaction batch per pending migration, enforcing the 40 statement `Sqls` limit. SQL files are split with the same lexer-aware handling for literals, quoted identifiers, comments, and dollar quotes. It must only be used by an approved operator outside this no-AWS worktree policy.

## Bootstrap Payloads

Generate DynamoDB payload metadata by default:

```bash
npm run gate:bootstrap -- --input <absolute-input-json>
```

Write full payload only to an explicit absolute path outside the Git worktree:

```bash
npm run gate:bootstrap -- --input <absolute-input-json> --out <absolute-user-output-json>
```

The bootstrap gate rejects plaintext password fields, recipient addresses, duplicate canonical usernames/user IDs/config keys/permission IDs, empty authorized units, invalid effective date ranges, and output paths inside Git. Payloads are emitted as per-table BatchWrite payload chunks of at most 25 writes. Operators must implement unprocessed-item retry when using the payload; this repo does not claim that application retry logic. Password hashes must already be `scrypt:v1` hashes. To create one locally after `npm run build`, use the explicit hash command and stdin:

When `--out` is used, the script requests file mode `0600`. That is POSIX best effort only; Windows ACL hardening remains the caller/operator responsibility.

```bash
node scripts/deployment/auth-hash-local.mjs --read-stdin
```

Never seed default users, passwords, recipients, provider templates, or governance records.

## Release Evidence

The release gate can validate caller-supplied JSON, but that validation is explicitly non-authoritative and not deploy-ready. Imported JSON validation returns `validation_only_not_deploy_ready` and still requires an immutable external registry image digest. Generate mode recomputes local evidence with `spawn` using `shell:false`, runs every local command even when external registry/signing evidence is absent, and returns `local_only_not_deploy_ready` with blockers. It stores command receipt hashes, not stdout/stderr bodies.

Generated/validated evidence covers:

- Clean Git tree and exact 40-character commit.
- Node 24.x and npm 11.x.
- `npm ci`, full CI, infra tests, Docker build, workspace secret scan, `git log -p --all --no-color` history secret scan, and audit evidence.
- Local Docker build receipt and local image inspection where available. Local image IDs remain local evidence and are not treated as external registry digests.
- Web bundle hash manifest.
- Product-truth digest.
- Redshift migration manifest digest.
- Native npm SBOM digest when supported.
- Signing status marked `external_required`; this repo does not fake signing.

Generate local unsigned evidence:

```bash
npm run gate:release -- --generate --stage nonprod --account 417675911859 --region ap-south-1 --database <database> --commit <40-char-commit>
```

Validate caller-supplied unsigned JSON:

```bash
npm run gate:release -- --evidence <absolute-release-evidence-json> --commit <40-char-commit>
```

Generated output remains blocked by `external_registry_digest_required`, `external_signing_verification_required`, and `docker_image_digest_required_for_deploy_ready` when no external registry digest is supplied. It cannot authorize prod deployment.

## CDK Sequencing

Nonprod false-mode smoke:

```bash
npm run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=false
```

Runtime-true synth reads one exact `aster-cdk-release-evidence-manifest/v1` file/object and derives image, web, migration, and release evidence digests from it. Raw release evidence fallback is rejected. File input must be an absolute bounded regular `.json` file outside the Git worktree. Independent digest context strings are comparison-only and mismatches fail. Nonprod unsigned runtime template smoke requires the explicit `unsignedLocalTemplateSmoke=true` flag.

Prod runtime remains fail-closed in this worktree because externally verifiable signing/attestation is unavailable. Do not claim prod runtime or deployment readiness from these local gates.

## Smoke And Failure Handling

Allowed offline smoke:

- `npm run test:gates`
- `npm run test:infra`
- false-mode synths with `apiRuntimeReady=false`
- root CI/build/test commands that do not call AWS or live browsers beyond local Playwright

Failure handling:

- Migration preflight failure: stop, fix ordering/checksum/policy, regenerate manifest, and do not apply.
- Bootstrap validation failure: stop, remove sensitive fields, regenerate hash or governance ids outside Git, and write only to a user path.
- Release gate failure: stop, rerun the missing local evidence command, regenerate unsigned evidence, and keep signing external.
- CDK runtime gate failure: stop and supply one internally consistent release evidence manifest and owner-approved context; do not use placeholders.
- Pipeline context failure: leave pipeline disabled until exact organization-owned IAM scope is available.

## Rollback

Create dry-run rollback plan only:

```bash
npm run gate:rollback -- --input <absolute-rollback-input-json>
```

Rollback requires current and previous exact `aster-cdk-release-evidence-manifest/v1` manifests plus a bounded approval reference. It recomputes release evidence and migration manifest digests, requires the image/web/migration values to match the embedded evidence, and then derives migration versions and irreversible crossings from the migration manifest entries. Actual execution remains external and unsigned inputs cannot authorize execution.
