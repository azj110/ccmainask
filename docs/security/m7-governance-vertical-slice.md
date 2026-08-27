# M7 Governance Vertical Slice

This slice adds server-side contracts, policy checks, orchestration, and API routes for governed export requests and governed action-email requests. It does not generate XLSX/PDF/CSV files and does not send email.

## Interaction Grounding

The implementation is grounded in the product-truth interaction ledger rows marked `REPLACED-SECURELY` for `generate_governed_export` and `launch_governed_action`.

- Export rows: `INT-L2777-8CB0C8825D`, `INT-L3370-9CC6A955DA`, `INT-L3435-614937D321`, `INT-L4008-249E64758C`, `INT-L4029-3B0B927D3B`, `INT-L4029-6CDB8A6499`, `INT-L4029-8106991E6D`, `INT-L4048-AE5B29A7B2`, `INT-L5321-7391983EE8`.
- Action-email/action rows: `INT-L2309-7CD8963067`, `INT-L2522-4D5F9F4218`, `INT-L2540-699D21256E`, `INT-L2547-9C6DD610EB`, `INT-L2548-3079B4C393`, `INT-L2549-136F81E4A1`, `INT-L2673-7D2EE85195`, `INT-L2701-153BE8E367`, `INT-L2704-FDACE10E96`, `INT-L2796-A6F698BFD8`, `INT-L2797-22EE25AD16`, `INT-L2798-FA3714498C`, `INT-L3033-28E720CC2E`, `INT-L3051-5E4CF38A6A`, `INT-L3052-6FCEFEB48E`, `INT-L3052-7A28C30401`, `INT-L3053-DBCAD55B0E`, `INT-L3304-5BB39C115B`, `INT-L3369-3DD00C3C70`, `INT-L3753-C44467CE1D`, `INT-L3832-BFA73BD28D`, `INT-L3870-B790BD97F7`, `INT-L4288-ACB64F5CAE`, `INT-L4323-76E3578303`, `INT-L4572-D60C41391C`, `INT-L4681-758BD2D93E`, `INT-L4707-BD139C91AA`.

These legacy client-side interactions are not replicated as `mailto`, local downloads, client-generated filenames, SQL, recipient addresses, or body text.

## Security Contract

- `@aster/contracts` exposes closed schemas for governed export and action-email create requests and public job statuses.
- Requests require explicit `{ orgId, clusterId, unitId }` scope, server-allowlisted `reportId` or `actionId`, canonical period/filter snapshots, and a caller idempotency key.
- The idempotency lookup key is the SHA-256 digest of canonical `{ kind, actorUserId, idempotencyKey }`. The request hash is a separate SHA-256 digest of canonical request content excluding `idempotencyKey`.
- Reusing the same idempotency key with the same request returns the current public job status without another provider enqueue. Reusing it with different request content returns `idempotency_conflict`; the API maps that safe error to HTTP `409`. The service independently verifies any existing journal record against the newly built job kind, actor, idempotency key hash, and request hash instead of trusting the store result alone.
- `requestedAt`, actor identity, recipients, provider templates, provider errors, audit details, filenames, filesystem paths, and SQL are not accepted from clients.
- Export formats are limited by contract to `xlsx`, `csv`, and `pdf`, then narrowed again by server-side effective-dated config.
- API responses return only safe public job status fields, including `pending`, without recipient, provider, audit, file, or PHI details.

## Authorization

Authorization runs before config lookup, audit append, or provider enqueue. Dashboard access remains insufficient for governed actions.

- Export requires `dashboard.read`, `report.read`, `export.run`, exact org-cluster-unit tuple scope, matching report scope, and matching export scope.
- Action email requires `dashboard.read`, `action.send`, exact org-cluster-unit tuple scope, and matching action scope.
- PHI export requires the export gates plus `phi_export.run` and `scope.phiExport === true`; missing capability fails closed.
- Missing `scope.actionIds` or `scope.phiExport` is treated as denied for backward-compatible session shapes.

## Orchestration Boundary

`@aster/governance` has no production in-memory defaults. Construction fails unless all ports are injected:

- effective-dated config repository
- atomic governance journal/store
- provider boundary
- clock
- role policy

Request flow:

1. Parse the closed request schema.
2. Authorize the principal and exact scope tuple.
3. Validate currently supported operational filters.
4. Load effective server config for the report/action and scope.
5. Re-authorize PHI/patient-detail capability if config requires it.
6. Resolve deterministic idempotency from canonical job kind, actor user ID, and idempotency key.
7. Atomically reserve a `pending` job and append immutable intent audit under the journal uniqueness constraint.
8. Return current public status for an existing same-payload reservation, or `idempotency_conflict` for same-key different-payload reuse.
9. Call the injected provider only for the reservation winner. Provider implementations must enqueue idempotently by deterministic `jobId`.
10. Atomically persist accepted status plus accepted audit after provider acceptance, or failed status plus provider-failed audit after provider rejection.

Provider and unexpected governance dependency failures are projected as `service_unavailable` without raw dependency details. Provider enqueue failures are audited as provider failures.

If the provider accepts but the accepted-outcome journal write fails, the service returns the truthful current public status, `pending`, does not write `provider_failed`, and relies on a future parent-approved reconciler/outbox boundary to resolve the job. Existing `pending`, `accepted`, and `failed` retries return the current public status without re-enqueue.

Status reads are actor-owned. A different user, including one with the same scope, receives `not_found` rather than `forbidden` unless an explicit admin/delegation model is added later.

## API Routes

Routes are mounted only when auth, governance service, and a governed mutation rate-limit boundary are injected.

- `POST /api/v1/governance/exports`
- `GET /api/v1/governance/exports/:jobId`
- `POST /api/v1/governance/action-emails`
- `GET /api/v1/governance/action-emails/:jobId`

Mutation routes require a restored `aster_sid` session, `Origin` matching `allowedOrigin`, and `x-aster-csrf: governed-mutation`. Production app construction fails without governance service and rate-limit boundary dependencies. Governance routes catch unexpected rate limiter or service dependency exceptions and return safe JSON `503` responses.

## Blockers

This is not M7 complete. Real export generation and email sending remain blocked until the parent integration approves governed datasets, output templates, effective-dated report/action config, recipient group mappings, a durable journal implementation, and pending-job reconciliation/outbox handling. No provider/email/export execution is enabled by this slice.
