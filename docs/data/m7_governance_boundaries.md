# M7 Governance Data Boundaries

This vertical slice intentionally stops at governed job/provider records. It does not add Redshift SQL, file rendering, attachment storage, or email delivery.

## Approved Boundary

- Contracts accept explicit operational scope, period, canonical filters, report/action ID, format where applicable, and idempotency key.
- The server supplies actor identity from the restored session and supplies `requestedAt` from the injected clock.
- The idempotency lookup digest is derived from canonical `{ kind, actorUserId, idempotencyKey }`. The request digest is computed from canonical request content with `idempotencyKey` removed, so same-actor, same-kind, same-key different-payload reuse fails with a safe conflict instead of overwriting or re-enqueueing.
- The server resolves report/action availability, provider template IDs, and recipient groups from injected effective-dated config.
- Providers receive only governed metadata and approved config references, not arbitrary client recipients, body text, filenames, paths, or SQL.
- Public statuses include `pending` and omit recipient addresses, provider responses, provider errors, audit internals, file locations, and raw data details.
- Job and audit persistence is exposed as one atomic governance journal/store port: reserve `pending` plus intent audit, persist accepted plus audit, persist failed plus provider-failed audit, and actor-owned job lookup.

## Current Filter Support

The governance service reuses the existing operational filter boundary. Until durable governed datasets are approved, non-empty payor filters and non-`All` case mix fail with `unsupported_filter`.

## Blocked Work

Real CSV/XLSX/PDF generation and action-email sending require parent-owned approval of:

- governed dataset contracts
- export templates
- email templates
- effective-dated report/action allowlists
- recipient group mappings
- durable atomic governance journal/store implementation
- pending-job reconciliation for provider-accepted jobs whose accepted outcome could not be persisted
