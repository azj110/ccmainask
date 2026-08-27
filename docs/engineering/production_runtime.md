# Production Runtime Wiring

This milestone adds offline-tested production wiring only. No AWS API, bootstrap, deploy, live database, secrets, browser, commit, or push was used.

## Runtime Construction

`apps/api/src/server.ts` calls `createProductionRuntimeDependencies` only when `NODE_ENV=production`. Development and test behavior still use explicit test dependencies or no dependencies. Production validates `APP_RELEASE_ID`, `ALLOWED_ORIGIN`, `AUTH_SESSION_SECRET`, optional `TRUSTED_PROXY_HOPS`, AWS region/account, table names, account/region-bound FIFO queue URLs, role IDs, governance rate-limit bounds, and Redshift mode before any listener starts. The same preflight remains runnable through `npm run preflight:runtime`, including AWS SDK v3 module resolution. Secrets are never logged.

`/ready` fails closed in production until DynamoDB table checks, SQS queue checks, and a bounded Redshift `select 1` check pass. Public readiness calls use a short process-local fresh cache, stale-while-revalidate only after a successful ready state, one in-flight dependency probe, and an AbortController timeout so request floods cannot fan out DynamoDB, SQS, or Redshift checks at cache boundaries. The readiness abort signal reaches Redshift Data API execute, poll, result collection, and poll sleep. Structured diagnostics contain only `event`, `routeId`, `requestId`, `releaseId`, and `errorClass`; they do not include cookies, request bodies, SQL, PHI, provider responses, dependency names, or exception messages. Responses expose only `ready` or `not_ready`. `/health` remains process-only.

## DynamoDB Schema

Auth table:

- User credential: `pk=USER#USERNAME#<canonical>`, `sk=CREDENTIAL`, with `principal` and `passwordHash`; this remains the credential lookup path and is not used for session restoration.
- Canonical principal: `pk=USER#ID#<userId>`, `sk=PRINCIPAL`, with `principal` only and no password hash. Session restoration uses a strongly consistent base-table read of this record and rejects missing or mismatched userId records.
- Login failure: `pk=LOGIN_FAILURE#<canonical>#SOURCE#<sourceHash>`, `sk=STATE`, with `failureCount`, `firstFailedAt`, optional `lockedUntil` for API logins. The API derives `sourceHash` from Express trusted proxy/peer resolution using HMAC-SHA256 and does not trust request bodies for source identity. Legacy username-only lock records are still honored for existing lockouts but new API failures are recorded against account plus server-derived source.
- Session: `pk=SESSION#<sessionId>`, `sk=STATE`, with `SessionRecord` fields and `ttl`.
- Session token lookup: `pk=SESSION_TOKEN#<tokenHash>`, `sk=LOOKUP`, with `sessionId`, `tokenHash`, and `ttl`.

Governance table:

- Job: `pk=GOV#JOB#<kind>#<jobId>`, `sk=JOB`, plus immutable request/idempotency hashes and `gsi1pk=ACTOR#<actorUserId>#<kind>`.
- Idempotency pointer: `pk=GOV#IDEMPOTENCY#<kind>#<idempotencyKeyHash>`, `sk=POINTER`.
- Audit event: `pk=GOV#AUDIT#<jobId>`, `sk=EVENT#<eventId>`. Audit writes are append-only conditional puts.
- Rate limit window: `pk=GOV#RATE#<actorUserId>#<route>`, `sk=WINDOW#<windowStartMs>`, with `count`, `windowStartMs`, and `ttl`. Each governed mutation consumes capacity through one conditional atomic update; condition failures and client errors fail closed.

Governance config table:

- Export approval: `pk=CONFIG#EXPORT#ORG#<org>#CLUSTER#<cluster>#UNIT#<unit>#<reportId>`, `sk=APPROVED`.
- Action approval: `pk=CONFIG#ACTION_EMAIL#ORG#<org>#CLUSTER#<cluster>#UNIT#<unit>#<actionId>`, `sk=APPROVED`.
- Approved rows must carry exact `scopeKey` and matching `reportId`/`actionId`. `effectiveFrom <= requestedAt < effectiveUntil`, with `effectiveUntil=null` as open ended, is evaluated using strict UTC datetimes. Provider template IDs and recipient group IDs reuse the shared bounded governance ID schema; whitespace, free text, PHI-looking addresses, and overlength values fail closed before any SQS enqueue. Missing, malformed, mismatched, disabled, or inactive config means fail closed. No approved records are invented by code.

## Redshift

The SQL executor uses a small lexer to rewrite executable `$1`-style placeholders into named Redshift Data API parameters and never interpolates values into SQL text. It sends AWS Data API parameters exactly as `{ name, value: string }`, stringifies finite numbers and booleans, rejects null bind values because the Data API has no valid null parameter representation, and leaves result decoding unchanged. It skips single quotes, double quotes, line comments, block comments, and dollar-quoted strings; rejects unterminated or invalid SQL placeholder constructs; requires finite numeric parameters; and rejects missing, extra, zero, or malformed placeholder indexes. It supports exactly one mode:

- Serverless: `REDSHIFT_WORKGROUP_NAME`, `REDSHIFT_DATABASE`, `REDSHIFT_SECRET_ARN`.
- Provisioned: `REDSHIFT_CLUSTER_IDENTIFIER`, `REDSHIFT_DATABASE`, and `REDSHIFT_SECRET_ARN`.

Execution polls with bounded timeout/backoff, fails on terminal or unknown states, paginates `GetStatementResult`, converts typed result fields/nulls, and attempts cancellation on timeout/error. Normal operational summary queries are unchanged; readiness is the caller that supplies an external abort signal.

## SQS Limitation

The API enqueues accepted export/action-email jobs only. Queue URLs must be HTTPS SQS FIFO URLs in the configured `AWS_REGION` and `AWS_ACCOUNT_ID`. FIFO group and dedup IDs are deterministic from job/scope, message schema version is explicit, and messages exclude patient identifiers and free-text PHI. If the provider accepts but accepted-status persistence fails, the public status remains truthfully `pending`; no provider-failed event is invented. A durable provider/outbox reconciler remains blocked external work.

## IAM And Network

Runtime mode creates customer-managed encrypted DynamoDB tables, encrypted FIFO queues/DLQs, Secrets Manager injection for the auth session secret, SQS and Redshift Data API interface endpoints, S3 and DynamoDB gateway endpoints, and task egress only to endpoint SGs, gateway prefix lists, and VPC DNS. The current CDK contract keeps the API origin internal behind CloudFront/VPC origin and an internal ALB; this remediation did not change CDK and did not perform live origin verification.

The task role is granted table/index read/write for runtime tables, read-only config table access, send-only queue access, Redshift Data API statement actions against the configured Redshift target, and read access to the configured Redshift secret. No broad Redshift credentials grants are added.

## Container

The API image builds only `apps/api` and the runtime package closure. The runtime stage installs the API workspace dependency closure only and copies compiled API/runtime package `dist` folders. It does not copy web `dist`, frontend source, CDK source, tests, docs, or Redshift migration source. The container runs as the nonroot `node` user with `readonlyRootFilesystem` compatibility and a direct `node apps/api/dist/server.js` command, so Node is PID 1. `apps/api/server` owns the HTTP server and performs idempotent SIGTERM/SIGINT close with a bounded force exit.

## Local Verification

- Final independent-review blocker pass: `43` runtime tests, `51` API tests, `82` focused auth/data/governance/contracts tests, and `13` CDK tests passed. `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run format:check`, `npm.cmd run build`, and root `npm.cmd ci` exited `0`; ports `3000` and `5173` had no listeners before the install gate. No live AWS, deployment, frontend implementation, ledger update, or new dependency was used.
- Parent final gates: `230` unit tests, `90` integration tests, `16` Playwright E2E, `3` accessibility tests, and `13` CDK tests passed; lint, typecheck, format, builds, product truth, secret scan, dependency audit, and diff checks passed.
- Browser regression: `16` Playwright E2E and `3` accessibility tests passed; no listener remained on port `4183`.
- Offline CDK synth: false and runtime modes for nonprod and prod exited `0` using placeholder-format context only; no AWS API call occurred. Runtime deployments require the real external inputs below.
- Final combined Docker build: `docker build --pull=false -t aster-command-center:runtime-final .` exited `0` with image manifest list `sha256:77195faf965a12d1ae42775f2222025baa4c742d774ba97500ce94f7048d3ae5`.
- Fail-fast run: the image without production environment exited `1` with `APP_RELEASE_ID is required in production`; no listener started.
- Image inspection: user is `node`; command is direct `node apps/api/dist/server.js`; AWS SDK resolves from production `node_modules`; runtime tests/source, web dist, and CDK files are absent.
- No config-valid container was started because readiness would call AWS dependencies; live AWS access was explicitly out of scope.
- Final independent delta review: PASS after readiness cancellation reached Redshift work, lockout contention retried the lock branch safely, and provider/recipient config identifiers adopted the bounded governance-ID schema.

## Bootstrap And Recovery

Required external bootstrap inputs still blocked:

- Real immutable API image digest in ECR.
- Real ACM certificates and DNS/SAN ownership for the CloudFront and ALB origin hostnames.
- Current CloudFront-origin-facing, `ap-south-1` S3, and DynamoDB prefix-list IDs.
- Auth users/password hashes plus canonical userId principal records with no credential material.
- Governance config approvals for exact scopes.
- Redshift database/workgroup or cluster and grants.
- Worker/provider implementations and durable reconciliation/outbox handling for accepted export/action-email jobs that remain `pending` after post-enqueue persistence failure.

Tables use PITR and prod retention/deletion protection. TTL applies to sessions/token lookups and governance rate-limit windows, not immutable audit. Rollback is image-digest rollback plus ECS circuit breaker; data recovery uses PITR or retained tables.
